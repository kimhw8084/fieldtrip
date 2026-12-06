import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { Page } from "@playwright/test"
import { createServer } from "vite"
import type { AppStore, Trip } from "../../src/domain/model"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
let storePromise: Promise<AppStore> | undefined

async function legacyRegressionStore(): Promise<AppStore> {
  storePromise ??= (async () => {
    const vite = await createServer({ root, configFile: resolve(root, "vite.config.ts"), server: { middlewareMode: true }, appType: "custom" })
    try {
      const migration = await vite.ssrLoadModule("/src/domain/legacy-import.ts") as { migrateLegacyTrip: () => Trip }
      const trip = migration.migrateLegacyTrip()
      return { schemaVersion: 1, activeTripId: trip.id, trips: [trip] }
    } finally {
      await vite.close()
    }
  })()
  return storePromise
}

export async function seedLegacyRegressionTrip(page: Page): Promise<void> {
  await page.locator(".plan-title-row h1").waitFor({ state: "visible" })
  const store = await legacyRegressionStore()
  await page.evaluate(async (value) => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    await new Promise<void>((resolveWrite, rejectWrite) => {
      const transaction = db.transaction("stores", "readwrite")
      transaction.objectStore("stores").put({ ...value, id: "root" })
      transaction.oncomplete = () => resolveWrite()
      transaction.onerror = () => rejectWrite(transaction.error)
      transaction.onabort = () => rejectWrite(transaction.error)
    })
    db.close()
  }, store)
  await page.reload()
  await page.getByRole("heading", { name: "San Francisco · family trip" }).waitFor({ state: "visible" })
}
