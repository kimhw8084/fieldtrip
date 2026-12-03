import { createServer, type Server } from "node:http"
import { expect, test, type Page } from "@playwright/test"
import AxeBuilder from "@axe-core/playwright"
import { seedPortlandFamilyTrip } from "./portland-family-fixture"

const passphrase = "synthetic-family-passphrase-2026"
let server: Server | undefined
let endpoint = ""
let remoteBody: string | null = null
let revision = 0
let writes = 0

function currentEtag() {
  return `"family-${revision}"`
}

function applyCors(requestOrigin: string | undefined, response: import("node:http").ServerResponse) {
  if (!requestOrigin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(requestOrigin)) {
    response.writeHead(403)
    response.end()
    return false
  }
  response.setHeader("Access-Control-Allow-Origin", requestOrigin)
  response.setHeader("Access-Control-Allow-Methods", "GET, PUT, OPTIONS")
  response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, If-Match, If-None-Match")
  response.setHeader("Access-Control-Expose-Headers", "ETag")
  response.setHeader("Access-Control-Max-Age", "600")
  response.setHeader("Vary", "Origin")
  return true
}

test.beforeEach(async () => {
  remoteBody = null
  revision = 0
  writes = 0
  server = createServer((request, response) => {
    if (!applyCors(request.headers.origin, response)) return
    if (request.method === "OPTIONS") {
      response.writeHead(204)
      response.end()
      return
    }
    if (request.url !== "/family/fieldtrip.enc.json") {
      response.writeHead(404)
      response.end()
      return
    }
    if (request.method === "GET") {
      if (remoteBody === null) {
        response.writeHead(404)
        response.end()
        return
      }
      response.writeHead(200, { ETag: currentEtag(), "Content-Type": "application/vnd.fieldtrip.encrypted+json" })
      response.end(remoteBody)
      return
    }
    if (request.method !== "PUT") {
      response.writeHead(405)
      response.end()
      return
    }
    const createOnly = request.headers["if-none-match"] === "*"
    const matchesCurrent = request.headers["if-match"] === currentEtag()
    if ((createOnly && remoteBody !== null) || (!createOnly && !matchesCurrent)) {
      response.writeHead(412)
      response.end()
      return
    }
    const chunks: Buffer[] = []
    request.on("data", (chunk: Buffer) => chunks.push(chunk))
    request.on("end", () => {
      remoteBody = Buffer.concat(chunks).toString("utf8")
      revision += 1
      writes += 1
      response.writeHead(204, { ETag: currentEtag() })
      response.end()
    })
  })
  await new Promise<void>((resolve, reject) => {
    server!.once("error", reject)
    server!.listen(0, "127.0.0.1", resolve)
  })
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("The local family-sync test endpoint did not start.")
  endpoint = `http://127.0.0.1:${address.port}/family/fieldtrip.enc.json`
})

test.afterEach(async () => {
  if (!server) return
  const closing = server
  server = undefined
  await new Promise<void>((resolve) => closing.close(() => resolve()))
})

async function openFamilySync(page: Page) {
  const toolsButton = page.getByRole("button", { name: /Trip tools and library|More/ }).last()
  await toolsButton.click()
  const form = page.locator(".family-sync-form")
  await form.waitFor({ state: "visible" })
  return form
}

async function submitFamilySync(form: ReturnType<Page["locator"]>, expectedMessage: RegExp) {
  await form.getByLabel("Shared file URL").fill(endpoint)
  await form.getByLabel("Family passphrase (16+ characters)").fill(passphrase)
  await form.getByRole("button", { name: "Sync family trips" }).click()
  await expect(form.locator('[role="status"]')).toContainText(expectedMessage)
  return form
}

async function syncPage(page: Page, expectedMessage: RegExp) {
  return submitFamilySync(await openFamilySync(page), expectedMessage)
}

async function readLibrary(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolve(request.result as Record<string, unknown>)
      request.onerror = () => reject(request.error)
    })
    db.close()
    const trips = store.trips as Array<{ id: string; name: string }>
    return { activeTripId: store.activeTripId, trips }
  })
}

async function renameLocalTrip(page: Page, name: string) {
  await page.evaluate(async (nextName) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolve(request.result as Record<string, unknown>)
      request.onerror = () => reject(request.error)
    })
    const trips = store.trips as Array<{ id: string; name: string }>
    const activeTrip = trips.find((trip) => trip.id === store.activeTripId)
    if (!activeTrip) throw new Error("Synthetic active trip is missing.")
    activeTrip.name = nextName
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction("stores", "readwrite")
      transaction.objectStore("stores").put({ ...store, id: "root" })
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error)
    })
    db.close()
  }, name)
}

test("encrypted family sync transfers across devices and preserves same-trip conflicts", async ({ page, browser }) => {
  await page.goto("/")
  await seedPortlandFamilyTrip(page)
  const ownerForm = await openFamilySync(page)
  const accessibility = await new AxeBuilder({ page })
    .include(".family-sync-section")
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze()
  expect(accessibility.violations.map((violation) => violation.id), JSON.stringify(accessibility.violations, null, 2)).toEqual([])
  await submitFamilySync(ownerForm, /Created the encrypted family copy/)
  expect(remoteBody).not.toContain("Portland family weekend")
  expect(remoteBody).not.toContain("Example stop 1A")
  expect(remoteBody).not.toContain(passphrase)
  expect(writes).toBe(1)

  const familyContext = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const familyPage = await familyContext.newPage()
  try {
    await familyPage.goto(new URL("/", page.url()).href)
    await expect(familyPage.getByRole("heading", { name: "New trip" })).toBeVisible()
    await syncPage(familyPage, /Downloaded the encrypted family copy/)
    const received = await readLibrary(familyPage)
    expect(received.trips.map((trip) => trip.name)).toContain("Portland family weekend · test fixture")
    expect(received.trips.find((trip) => trip.id === received.activeTripId)?.name).toBe("Portland family weekend · test fixture")

    await renameLocalTrip(page, "Owner device edit · synthetic")
    await page.reload()
    await syncPage(page, /Saved the family changes/)
    expect(writes).toBe(2)
    const ownerVersion = remoteBody

    await renameLocalTrip(familyPage, "Family device edit · synthetic")
    await familyPage.reload()
    const familyForm = await openFamilySync(familyPage)
    await familyForm.getByLabel("Shared file URL").fill(endpoint)
    await familyForm.getByLabel("Family passphrase (16+ characters)").fill(passphrase)
    await familyForm.getByRole("button", { name: "Sync family trips" }).click()
    await expect(familyForm.locator('[role="alert"]')).toContainText("Both devices changed")
    await expect(familyForm.locator('[role="alert"]')).toContainText("No edits were overwritten")
    expect(writes).toBe(2)
    expect(remoteBody).toBe(ownerVersion)
  } finally {
    await familyContext.close()
  }
})
