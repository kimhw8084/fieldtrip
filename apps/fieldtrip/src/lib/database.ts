import Dexie, { type Table } from "dexie"
import { sha256 } from "@noble/hashes/sha2.js"
import type { AppStore, Trip } from "@/domain/model"
import { appStoreSchema } from "@/domain/schema"
import { sha256Bytes } from "@/lib/hash"

export type OfflineMapPack = {
  id: "active"
  fileName: string
  originalName: string
  sizeBytes: number
  sha256: string
  tileType: "raster" | "vector"
  bounds: [number, number, number, number]
  center: [number, number]
  minZoom: number
  maxZoom: number
  attribution: string
  licenseUrl: string
  installedAt: string
  integrityVersion?: 1
}

export type OfflineMapChunk = { packHash: string; index: number; data: ArrayBuffer; sha256?: string }
export type UndoSnapshot = { id?: number; savedAt: string; store: AppStore }
export const offlineMapChunkSize = 4 * 1024 * 1024
export const undoHistoryLimit = 25

export class OfflineMapPackIntegrityError extends Error {
  readonly pack: OfflineMapPack

  constructor(pack: OfflineMapPack, message: string) {
    super(message)
    this.pack = pack
    this.name = "OfflineMapPackIntegrityError"
  }
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")

class FieldtripDatabase extends Dexie {
  stores!: Table<AppStore, string>
  mapPacks!: Table<OfflineMapPack, string>
  mapChunks!: Table<OfflineMapChunk, [string, number]>
  undoSnapshots!: Table<UndoSnapshot, number>

  constructor() {
    super("fieldtrip-v1")
    this.version(1).stores({ stores: "id" })
    this.version(2).stores({ stores: "id", mapPacks: "id" })
    this.version(3).stores({ stores: "id", mapPacks: "id", mapChunks: "[packHash+index],packHash" })
    this.version(4).stores({ stores: "id", mapPacks: "id", mapChunks: "[packHash+index],packHash", undoSnapshots: "++id,savedAt" })
  }
}

export const database = new FieldtripDatabase()
const storeKey = "root"

export async function loadStore(): Promise<AppStore> {
  const existing = await database.stores.get(storeKey)
  if (!existing) {
    const { createFirstRunStore } = await import("@/domain/first-run")
    const seed = createFirstRunStore()
    await saveStore(seed)
    return seed
  }
  const parsed = appStoreSchema.safeParse(existing)
  if (!parsed.success) throw new Error("Your local itinerary needs recovery. Export a backup before continuing.")
  return parsed.data
}

export async function saveStore(store: AppStore): Promise<void> {
  const validated = appStoreSchema.parse(store)
  await database.transaction("rw", database.stores, async () => {
    await database.stores.put({ ...validated, id: storeKey } as AppStore & { id: string })
  })
}

export async function replaceStore(store: AppStore): Promise<void> {
  const validated = appStoreSchema.parse(store)
  await database.transaction("rw", database.stores, async () => {
    await database.stores.put({ ...validated, id: storeKey } as AppStore & { id: string })
  })
}

export async function loadLatestUndoSnapshot(): Promise<AppStore | null> {
  const entry = await database.undoSnapshots.orderBy("id").last()
  return entry?.store ?? null
}

export async function loadUndoHistory(): Promise<AppStore[]> {
  const entries = await database.undoSnapshots.orderBy("id").reverse().limit(undoHistoryLimit).toArray()
  return entries.reverse().map((entry) => entry.store)
}

export async function saveUndoSnapshot(store: AppStore): Promise<void> {
  await database.undoSnapshots.add({ savedAt: new Date().toISOString(), store })
  const excess = await database.undoSnapshots.orderBy("id").reverse().offset(undoHistoryLimit).primaryKeys()
  if (excess.length) await database.undoSnapshots.bulkDelete(excess)
}

export async function removeLatestUndoSnapshot(): Promise<void> {
  const latest = await database.undoSnapshots.orderBy("id").last()
  if (latest?.id !== undefined) await database.undoSnapshots.delete(latest.id)
}

export async function addTrip(store: AppStore, trip: Trip): Promise<AppStore> {
  const next = { ...store, activeTripId: trip.id, trips: [...store.trips, trip] }
  await saveStore(next)
  return next
}

export async function loadOfflineMapPack(): Promise<OfflineMapPack | null> {
  const stored = await database.mapPacks.get("active") as (OfflineMapPack & { blob?: Blob }) | undefined
  if (!stored) return null
  if (stored.blob instanceof Blob) {
    const { blob, ...metadata } = stored
    const migrated = { ...metadata, integrityVersion: 1 as const }
    await saveOfflineMapPack(migrated, blob)
    return migrated
  }
  if (!Number.isSafeInteger(stored.sizeBytes) || stored.sizeBytes <= 0 || !/^[a-f0-9]{64}$/.test(stored.sha256)) {
    throw new OfflineMapPackIntegrityError(stored, "The saved offline map details are invalid. Remove this pack or install it again; your itinerary is intact.")
  }
  const chunkCount = Math.ceil(stored.sizeBytes / offlineMapChunkSize)
  if (await database.mapChunks.where("packHash").equals(stored.sha256).count() !== chunkCount) {
    throw new OfflineMapPackIntegrityError(stored, "Offline map data is incomplete. Remove this pack or install it again; your itinerary is intact.")
  }
  if (stored.integrityVersion === 1) return stored

  const packHash = sha256.create()
  const legacyDigests: string[] = []
  for (let index = 0; index < chunkCount; index += 1) {
    const chunk = await database.mapChunks.get([stored.sha256, index])
    const expectedBytes = Math.min(offlineMapChunkSize, stored.sizeBytes - index * offlineMapChunkSize)
    if (!chunk || chunk.data.byteLength !== expectedBytes) {
      throw new OfflineMapPackIntegrityError(stored, "Offline map data is incomplete. Remove this pack or install it again; your itinerary is intact.")
    }
    const bytes = new Uint8Array(chunk.data)
    packHash.update(bytes)
    if (chunk.sha256) {
      throw new OfflineMapPackIntegrityError(stored, "Offline map data has an incomplete integrity record. Remove this pack or install it again; your itinerary is intact.")
    }
    legacyDigests.push(sha256Bytes(bytes))
  }
  if (hex(packHash.digest()) !== stored.sha256) {
    throw new OfflineMapPackIntegrityError(stored, "Offline map data failed its SHA-256 check. Remove this pack or install it again; your itinerary is intact.")
  }
  const migrated: OfflineMapPack = { ...stored, integrityVersion: 1 }
  await database.transaction("rw", database.mapPacks, database.mapChunks, async () => {
    for (let index = 0; index < chunkCount; index += 1) {
      await database.mapChunks.update([stored.sha256, index], { sha256: legacyDigests[index] })
    }
    await database.mapPacks.put(migrated)
  })
  return migrated
}

async function storedPackMatchesFile(packHash: string, file: File | Blob): Promise<boolean> {
  const chunkCount = Math.ceil(file.size / offlineMapChunkSize)
  if (chunkCount === 0) return false
  for (let index = 0; index < chunkCount; index += 1) {
    const start = index * offlineMapChunkSize
    const end = Math.min(start + offlineMapChunkSize, file.size)
    const chunk = await database.mapChunks.get([packHash, index])
    if (!chunk || chunk.data.byteLength !== end - start) return false
    const bytes = new Uint8Array(chunk.data)
    const actualHash = sha256Bytes(bytes)
    const incomingHash = sha256Bytes(new Uint8Array(await file.slice(start, end).arrayBuffer()))
    if (actualHash !== incomingHash) return false
    await database.mapChunks.update([packHash, index], { sha256: actualHash })
  }
  return (await database.mapChunks.where("packHash").equals(packHash).count()) === chunkCount
}

export async function saveOfflineMapPack(pack: OfflineMapPack, file: File | Blob, onProgress?: (percent: number) => void): Promise<void> {
  const verifiedPack: OfflineMapPack = { ...pack, integrityVersion: 1 }
  const previous = await database.mapPacks.get("active")
  if (previous?.sha256 === pack.sha256 && await storedPackMatchesFile(pack.sha256, file)) {
    await database.mapPacks.put(verifiedPack)
    return
  }
  await database.mapChunks.where("packHash").equals(pack.sha256).delete()
  try {
    const chunks = Math.ceil(file.size / offlineMapChunkSize)
    const batchSize = 4
    let batch: { packHash: string; index: number; data: ArrayBuffer; sha256: string }[] = []
    for (let index = 0; index < chunks; index += 1) {
      const start = index * offlineMapChunkSize
      const data = await file.slice(start, Math.min(start + offlineMapChunkSize, file.size)).arrayBuffer()
      batch.push({ packHash: pack.sha256, index, data, sha256: sha256Bytes(new Uint8Array(data)) })
      if (batch.length === batchSize || index === chunks - 1) {
        await database.mapChunks.bulkPut(batch)
        onProgress?.(Math.round(((index + 1) / chunks) * 100))
        batch = []
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
      }
    }
    await database.transaction("rw", database.mapPacks, database.mapChunks, async () => {
      await database.mapPacks.put(verifiedPack)
      if (previous && previous.sha256 !== pack.sha256) await database.mapChunks.where("packHash").equals(previous.sha256).delete()
    })
  } catch (error) {
    await database.mapChunks.where("packHash").equals(pack.sha256).delete()
    throw error
  }
}

export async function removeOfflineMapPack(): Promise<void> {
  await database.transaction("rw", database.mapPacks, database.mapChunks, async () => {
    await database.mapPacks.delete("active")
    await database.mapChunks.clear()
  })
}
