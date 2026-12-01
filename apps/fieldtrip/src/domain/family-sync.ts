import type { AppStore, Trip } from "./model"
import { appStoreSchema } from "./schema"
import { decryptPrivateBackup, encryptPrivateBackup } from "./private-backup"
import { sha256Bytes } from "../lib/hash"

const STATE_PREFIX = "fieldtrip.family-sync.v1."
const MAX_REMOTE_BYTES = 15_000_000

export type FamilySyncCredentials = {
  endpoint: string
  username: string
  password: string
  passphrase: string
}

export type FamilySyncCheckpoint = {
  version: 1
  storeHash: string
  tripHashes: Record<string, string>
  etag: string | null
  syncedAt: string
}

export type FamilySyncResult = {
  store: AppStore
  changedLocal: boolean
  message: string
  checkpoint: FamilySyncCheckpoint
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).sort().filter((key) => record[key] !== undefined).map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`
  }
  return JSON.stringify(value) ?? "null"
}

export function familySyncHash(value: unknown): string {
  return sha256Bytes(new TextEncoder().encode(canonical(value)))
}

export function validateFamilySyncEndpoint(value: string): string {
  let url: URL
  try { url = new URL(value.trim()) }
  catch { throw new Error("Enter the HTTPS URL for the shared WebDAV file.") }
  const localHost = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  if (url.protocol !== "https:" && !(url.protocol === "http:" && localHost)) {
    throw new Error("Family sync requires HTTPS (HTTP is allowed only for localhost).")
  }
  if (url.username || url.password || url.search || url.hash || url.pathname === "/" || url.pathname.endsWith("/")) {
    throw new Error("Use a full file URL without a username, password, query, or fragment.")
  }
  return url.href
}

function stateKey(endpoint: string): string {
  return `${STATE_PREFIX}${familySyncHash(endpoint)}`
}

export function loadFamilySyncCheckpoint(endpoint: string): FamilySyncCheckpoint | null {
  try {
    const raw = window.localStorage.getItem(stateKey(endpoint))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<FamilySyncCheckpoint>
    if (parsed.version !== 1 || typeof parsed.storeHash !== "string" || !parsed.tripHashes || typeof parsed.tripHashes !== "object" || typeof parsed.syncedAt !== "string" || (parsed.etag !== null && typeof parsed.etag !== "string")) return null
    return parsed as FamilySyncCheckpoint
  } catch {
    throw new Error("This browser cannot read the local family-sync checkpoint. Allow local storage, then retry.")
  }
}

export function saveFamilySyncCheckpoint(endpoint: string, checkpoint: FamilySyncCheckpoint): void {
  try { window.localStorage.setItem(stateKey(endpoint), JSON.stringify(checkpoint)) }
  catch { throw new Error("The family copy synced, but this browser could not save its local sync checkpoint. Retry once while online.") }
}

function isPristineStarterStore(store: AppStore): boolean {
  if (store.trips.length !== 1 || store.activeTripId !== "first-run-trip") return false
  const trip = store.trips[0]
  return trip.id === "first-run-trip" && !trip.places.length && !trip.bookings.length && !trip.costs.length && !trip.evidence.length &&
    !trip.photos?.length && !trip.sourceBundles?.length && !trip.legacySource &&
    trip.scenarios.every((scenario) => scenario.days.every((day) => !day.activities.length && !day.legs.length))
}

function tripHashes(store: AppStore): Record<string, string> {
  return Object.fromEntries(store.trips.map((trip) => [trip.id, familySyncHash(trip)]))
}

function equalHash(left: string | undefined, right: string | undefined): boolean {
  return left === right
}

function mergeFirstSync(local: AppStore, remote: AppStore): AppStore {
  if (isPristineStarterStore(local)) return remote
  const localById = new Map(local.trips.map((trip) => [trip.id, trip]))
  for (const trip of remote.trips) {
    const existing = localById.get(trip.id)
    if (existing && familySyncHash(existing) !== familySyncHash(trip)) {
      throw new Error(`“${trip.name}” exists on both devices with different edits. No data was changed; use encrypted backup to reconcile this trip.`)
    }
    if (!existing) localById.set(trip.id, trip)
  }
  if (localById.size > 50) throw new Error("The trip library is over the 50-trip sync limit. Archive or remove trips before syncing.")
  const trips = [...localById.values()]
  const merged = { schemaVersion: 1 as const, activeTripId: local.activeTripId, trips }
  if (!trips.some((trip) => trip.id === merged.activeTripId)) merged.activeTripId = remote.activeTripId
  return appStoreSchema.parse(merged)
}

function mergeConcurrent(local: AppStore, remote: AppStore, checkpoint: FamilySyncCheckpoint): AppStore {
  const localById = new Map(local.trips.map((trip) => [trip.id, trip]))
  const remoteById = new Map(remote.trips.map((trip) => [trip.id, trip]))
  const localHashes = tripHashes(local)
  const remoteHashes = tripHashes(remote)
  const ids = new Set([...Object.keys(checkpoint.tripHashes), ...Object.keys(localHashes), ...Object.keys(remoteHashes)])
  const trips: Trip[] = []
  const conflicts: string[] = []

  for (const id of ids) {
    const baseHash = checkpoint.tripHashes[id]
    const localHash = localHashes[id]
    const remoteHash = remoteHashes[id]
    const localChanged = !equalHash(localHash, baseHash)
    const remoteChanged = !equalHash(remoteHash, baseHash)
    const localTrip = localById.get(id)
    const remoteTrip = remoteById.get(id)

    if (localChanged && remoteChanged && !equalHash(localHash, remoteHash)) {
      conflicts.push(localTrip?.name ?? remoteTrip?.name ?? id)
      continue
    }
    const selected = localChanged ? localTrip : remoteChanged ? remoteTrip : localTrip ?? remoteTrip
    if (selected) trips.push(selected)
  }

  if (conflicts.length) throw new Error(`Both devices changed ${conflicts.map((name) => `“${name}”`).join(", ")}. No edits were overwritten. Sync that trip again after choosing one version.`)
  if (!trips.length || trips.length > 50) throw new Error("The merged trip library is outside the supported 1–50 trip range. No data was changed.")
  const activeTripId = trips.some((trip) => trip.id === local.activeTripId) ? local.activeTripId : remote.activeTripId
  return appStoreSchema.parse({ schemaVersion: 1, activeTripId, trips })
}

function basicAuth(username: string, password: string): string | null {
  if (!username && !password) return null
  if (!username || !password) throw new Error("Enter both the WebDAV username and password, or leave both blank.")
  const bytes = new TextEncoder().encode(`${username}:${password}`)
  let binary = ""
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000))
  return `Basic ${btoa(binary)}`
}

function checkpointFor(store: AppStore, etag: string | null): FamilySyncCheckpoint {
  return { version: 1, storeHash: familySyncHash(store), tripHashes: tripHashes(store), etag, syncedAt: new Date().toISOString() }
}

async function readRemote(endpoint: string, authorization: string | null, passphrase: string): Promise<{ store: AppStore; etag: string | null } | null> {
  let response: Response
  try {
    response = await fetch(endpoint, { method: "GET", cache: "no-store", credentials: "omit", redirect: "error", headers: authorization ? { Authorization: authorization } : undefined })
  } catch {
    throw new Error("Could not reach the family file. Check HTTPS, WebDAV CORS, and this device’s connection.")
  }
  if (response.status === 404 || response.status === 410) return null
  if (!response.ok) throw new Error(`Family file could not be read (HTTP ${response.status}). Check its URL and WebDAV access.`)
  const body = await response.text()
  if (new TextEncoder().encode(body).byteLength > MAX_REMOTE_BYTES) throw new Error("The encrypted family file exceeds the 15 MB limit.")
  const parsed: unknown = JSON.parse(await decryptPrivateBackup(body, passphrase))
  return { store: appStoreSchema.parse(parsed), etag: strongEtag(response.headers.get("ETag")) }
}

function strongEtag(value: string | null): string | null {
  if (!value || !/^"[^"\r\n]*"$/.test(value)) return null
  return value
}

async function writeRemote(endpoint: string, encrypted: string, authorization: string | null, etag: string | null, createOnly = false): Promise<string | null> {
  const headers: Record<string, string> = { "Content-Type": "application/vnd.fieldtrip.encrypted+json" }
  if (authorization) headers.Authorization = authorization
  if (createOnly) headers["If-None-Match"] = "*"
  else if (etag) headers["If-Match"] = etag
  else throw new Error("This WebDAV server does not provide a strong ETag, so Fieldtrip cannot safely update the shared file.")
  let response: Response
  try { response = await fetch(endpoint, { method: "PUT", body: encrypted, cache: "no-store", credentials: "omit", redirect: "error", headers }) }
  catch { throw new Error("Could not update the family file. Check WebDAV CORS and this device’s connection.") }
  if (response.status === 412 || response.status === 409) throw new Error("The family file changed during sync. Nothing was overwritten; retry to download the newer copy first.")
  if (!response.ok) throw new Error(`Family file could not be saved (HTTP ${response.status}). Check WebDAV write access.`)
  return strongEtag(response.headers.get("ETag"))
}

export async function syncFamilyStore(local: AppStore, credentials: FamilySyncCredentials): Promise<FamilySyncResult> {
  const endpoint = validateFamilySyncEndpoint(credentials.endpoint)
  if (credentials.passphrase.length < 16) throw new Error("Use a family sync passphrase with at least 16 characters.")
  const authorization = basicAuth(credentials.username.trim(), credentials.password)
  const checkpoint = loadFamilySyncCheckpoint(endpoint)
  const localHash = familySyncHash(local)
  const remote = await readRemote(endpoint, authorization, credentials.passphrase)

  if (!remote) {
    if (checkpoint) throw new Error("The shared file was removed after this device synced. No replacement was created; restore it from backup or choose a new file URL.")
    const encrypted = await encryptPrivateBackup(JSON.stringify(local), credentials.passphrase)
    const etag = await writeRemote(endpoint, encrypted, authorization, null, true)
    const nextCheckpoint = checkpointFor(local, etag)
    return { store: local, changedLocal: false, message: "Created the encrypted family copy.", checkpoint: nextCheckpoint }
  }

  const remoteHash = familySyncHash(remote.store)
  let next: AppStore
  let message: string
  let combinedConcurrentChanges = false
  if (!checkpoint) {
    next = mergeFirstSync(local, remote.store)
    message = familySyncHash(next) === remoteHash ? "Downloaded the encrypted family copy." : "Merged separate trips into the encrypted family copy."
  } else if (localHash === remoteHash) {
    next = local
    message = "Family copy is already up to date."
  } else if (localHash === checkpoint.storeHash) {
    next = remote.store
    message = "Downloaded the latest family changes."
  } else if (remoteHash === checkpoint.storeHash) {
    next = local
    message = "Uploaded this device’s family changes."
  } else {
    next = mergeConcurrent(local, remote.store, checkpoint)
    message = "Combined changes to separate trips and saved the family copy."
    combinedConcurrentChanges = true
  }

  const nextHash = familySyncHash(next)
  let etag = remote.etag
  if (nextHash !== remoteHash) {
    const encrypted = await encryptPrivateBackup(JSON.stringify(next), credentials.passphrase)
    etag = await writeRemote(endpoint, encrypted, authorization, remote.etag)
    message = combinedConcurrentChanges ? "Combined changes to separate trips and saved the family copy." : "Saved the family changes."
  }
  return { store: next, changedLocal: nextHash !== localHash, message, checkpoint: checkpointFor(next, etag) }
}
