import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createFirstRunStore } from "../src/domain/first-run"
import { decryptPrivateBackup, encryptPrivateBackup } from "../src/domain/private-backup"
import { syncFamilyStore, saveFamilySyncCheckpoint, validateFamilySyncEndpoint } from "../src/domain/family-sync"
import type { AppStore } from "../src/domain/model"

const endpoint = "https://files.example/family/fieldtrip.enc.json"
const passphrase = "family-winter-train-and-snow"

function library(): AppStore {
  const store = createFirstRunStore(new Date("2026-11-28T12:00:00.000Z"), "Asia/Tokyo")
  const other = structuredClone(store.trips[0])
  other.id = "other-trip"
  other.name = "Portland weekend"
  other.baseScenarioId = "baseline:other-trip"
  other.activeScenarioId = other.baseScenarioId
  other.scenarios[0].id = other.baseScenarioId
  other.scenarios[0].days[0].id = "day:other-trip"
  return { ...store, trips: [...store.trips, other] }
}

let remoteBody: string | null
let remoteRevision: number
let writeCount: number
let localStorageData: Map<string, string>

function remoteSet(body: string) {
  remoteBody = body
  remoteRevision += 1
}

beforeEach(() => {
  remoteBody = null
  remoteRevision = 0
  writeCount = 0
  localStorageData = new Map()
  vi.stubGlobal("window", { localStorage: {
    getItem: (key: string) => localStorageData.get(key) ?? null,
    setItem: (key: string, value: string) => { localStorageData.set(key, value) },
  } })
  vi.stubGlobal("fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET"
    if (method === "GET") {
      if (!remoteBody) return new Response(null, { status: 404 })
      return new Response(remoteBody, { status: 200, headers: { ETag: `"revision-${remoteRevision}"` } })
    }
    writeCount += 1
    const headers = new Headers(init?.headers)
    const currentEtag = remoteBody ? `"revision-${remoteRevision}"` : null
    if (headers.has("If-None-Match") && remoteBody) return new Response(null, { status: 412 })
    if (headers.has("If-Match") && headers.get("If-Match") !== currentEtag) return new Response(null, { status: 412 })
    remoteSet(String(init?.body ?? ""))
    return new Response(null, { status: 204, headers: { ETag: `"revision-${remoteRevision}"` } })
  })
})

afterEach(() => vi.unstubAllGlobals())

async function syncAndRemember(store: AppStore) {
  const result = await syncFamilyStore(store, { endpoint, username: "", password: "", passphrase })
  saveFamilySyncCheckpoint(endpoint, result.checkpoint)
  return result
}

describe("encrypted family sync", () => {
  it("requires a private file URL over HTTPS and keeps credentials out of the URL", () => {
    expect(validateFamilySyncEndpoint(endpoint)).toBe(endpoint)
    expect(validateFamilySyncEndpoint("http://localhost:8787/family/file.json")).toBe("http://localhost:8787/family/file.json")
    expect(() => validateFamilySyncEndpoint("http://files.example/family/file.json")).toThrow(/HTTPS/)
    expect(() => validateFamilySyncEndpoint("https://alice:secret@files.example/family/file.json")).toThrow(/without a username/)
    expect(() => validateFamilySyncEndpoint("https://files.example/family/file.json?token=secret")).toThrow(/without a username/)
  })

  it("creates ciphertext-only remote state with conditional first write, then detects no-op sync", async () => {
    const local = library()
    const created = await syncAndRemember(local)
    expect(created.changedLocal).toBe(false)
    expect(created.message).toMatch(/Created the encrypted family copy/)
    expect(remoteBody).not.toContain("Portland weekend")
    expect(remoteBody).not.toContain(passphrase)
    expect(writeCount).toBe(1)
    const unchanged = await syncAndRemember(local)
    expect(unchanged.message).toMatch(/already up to date/)
    expect(writeCount).toBe(1)
    const plaintext = await decryptPrivateBackup(remoteBody!, passphrase)
    expect(JSON.parse(plaintext)).toEqual(local)
  })

  it("pulls the family copy into a clean device without retaining its empty starter trip", async () => {
    const family = library()
    remoteSet(await encryptPrivateBackup(JSON.stringify(family), passphrase))
    const freshDevice = createFirstRunStore(new Date("2026-11-28T12:00:00.000Z"), "Asia/Tokyo")
    const result = await syncAndRemember(freshDevice)
    expect(result.changedLocal).toBe(true)
    expect(result.message).toMatch(/Downloaded the encrypted family copy/)
    expect(result.store).toEqual(family)
    expect(writeCount).toBe(0)
  })

  it("combines changes to separate trips but stops on same-trip conflicts", async () => {
    const base = library()
    await syncAndRemember(base)

    const local = structuredClone(base)
    local.trips[0].name = "Family trip, edited on phone"
    const remote = structuredClone(base)
    remote.trips[1].name = "Portland weekend, edited on tablet"
    remoteSet(await encryptPrivateBackup(JSON.stringify(remote), passphrase))

    const merged = await syncAndRemember(local)
    expect(merged.store.trips.map((trip) => trip.name)).toEqual(["Family trip, edited on phone", "Portland weekend, edited on tablet"])
    expect(merged.message).toMatch(/Combined changes/)

    const localConflict = structuredClone(merged.store)
    localConflict.trips[0].name = "Phone version"
    const remoteConflict = structuredClone(merged.store)
    remoteConflict.trips[0].name = "Tablet version"
    remoteSet(await encryptPrivateBackup(JSON.stringify(remoteConflict), passphrase))
    const writesBeforeConflict = writeCount
    await expect(syncFamilyStore(localConflict, { endpoint, username: "", password: "", passphrase })).rejects.toThrow(/Both devices changed/)
    expect(writeCount).toBe(writesBeforeConflict)
  })

  it("rejects first-write races and wrong passphrases without replacing the remote file", async () => {
    const local = library()
    remoteSet(await encryptPrivateBackup(JSON.stringify(library()), passphrase))
    await expect(syncFamilyStore(local, { endpoint, username: "", password: "", passphrase: "a-different-family-passphrase" })).rejects.toThrow(/incorrect/)
    expect(writeCount).toBe(0)
    await expect(syncFamilyStore(local, { endpoint, username: "", password: "", passphrase: "too-short" })).rejects.toThrow(/16 characters/)
  })
})
