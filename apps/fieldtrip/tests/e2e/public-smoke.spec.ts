import { expect, test, type Locator, type Page } from "@playwright/test"
import AxeBuilder from "@axe-core/playwright"
import { seedPortlandFamilyTrip } from "./portland-family-fixture"

async function activate(page: Page, locator: Locator) {
  const browser = page.context().browser()?.browserType().name()
  const mobileSafari = await page.evaluate(() => /iPhone|iPad|iPod/i.test(navigator.userAgent))
  if (browser === "webkit" && !mobileSafari) {
    await locator.focus()
    await locator.press("Enter")
  } else if (mobileSafari) await locator.tap()
  else await locator.click()
}

test("fresh install opens a blank local trip", async ({ page }) => {
  await page.goto("/")
  await expect(page.getByRole("heading", { name: "New trip" })).toBeVisible()
  await expect(page.getByTestId("empty-itinerary")).toBeVisible()
  await expect(page.locator(".activity-card")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Add first stop" })).toBeVisible()
})

test("synthetic itinerary supports Today directions and an accessible inspection", async ({ page }) => {
  await page.goto("/")
  await seedPortlandFamilyTrip(page)
  await expect(page.getByRole("heading", { name: "Portland family weekend · test fixture" })).toBeVisible()
  await expect(page.locator(".activity-card")).toHaveCount(3)
  await expect(page.getByText("Example stop 1A", { exact: true })).toBeVisible()

  await activate(page, page.getByRole("button", { name: "Today" }))
  const directions = page.getByRole("link", { name: "Open directions" })
  await expect(directions).toBeVisible()
  await expect(directions).toHaveAttribute("target", "_blank")
  const destination = new URL(await directions.getAttribute("href") ?? "")
  expect(destination.origin).toBe("https://www.google.com")
  expect(destination.pathname).toBe("/maps/dir/")
  expect(destination.searchParams.get("destination")).toBe("45.52,-122.681")

  const accessibility = await new AxeBuilder({ page })
    .include(".today-panel")
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze()
  expect(accessibility.violations.map((violation) => violation.id)).toEqual([])

  if ((page.viewportSize()?.width ?? 1440) <= 720) {
    await page.reload()
    await expect(page.locator(".app-shell")).toHaveAttribute("data-section", "map")
    await expect(page.locator(".app-shell")).toHaveAttribute("data-sheet", "compact")
    await expect(page.locator(".map-region")).toBeVisible()
    await expect.poll(() => page.locator(".map-place-dot").count()).toBeGreaterThan(0)
    await expect(page.getByTestId("map-status")).toHaveAttribute("data-map-idle", "true")
    const everyPinIsUnobstructed = await page.evaluate(() => {
      const map = document.querySelector(".map-region")?.getBoundingClientRect()
      const sheet = document.querySelector(".plan-pane")?.getBoundingClientRect()
      const pins = [...document.querySelectorAll(".map-place-dot")]
      const obstacles = [".map-top-controls > *", ".map-provider-note", ".map-status", ".map-route-tray", ".time-scrubber", ".maplibregl-ctrl"]
        .flatMap((selector) => [...document.querySelectorAll(selector)])
        .map((item) => item.getBoundingClientRect())
      if (!map || !sheet || pins.length === 0) return false
      return pins.every((pin) => {
        const bounds = pin.getBoundingClientRect()
        if (bounds.left < map.left || bounds.right > map.right || bounds.top < map.top || bounds.bottom > sheet.top) return false
        return obstacles.every((obstacle) => bounds.right <= obstacle.left || bounds.left >= obstacle.right || bounds.bottom <= obstacle.top || bounds.top >= obstacle.bottom)
      })
    })
    expect(everyPinIsUnobstructed).toBe(true)
  }
})

test("synthetic map preserves every disconnected journey segment and its evidence", async ({ page }, testInfo) => {
  await page.goto("/")
  await seedPortlandFamilyTrip(page)
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolveStore, rejectStore) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
      request.onerror = () => rejectStore(request.error)
    })
    const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
    const scenario = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.activeScenarioId)!
    const day = (scenario.days as Array<Record<string, unknown>>)[0]
    const leg = (day.legs as Array<Record<string, unknown>>)[0]
    const first = (leg.segments as Array<Record<string, unknown>>)[0]
    leg.segments = [first, {
      ...first,
      id: "synthetic-segment-reference",
      mode: "rail",
      kind: "ride",
      departure: "10:05",
      arrival: "10:31",
      durationMinutes: 26,
      durationStatus: "estimate",
      geometryQuality: "reference",
      geometry: [[-122.658, 45.514], [-122.651, 45.518]],
      geometrySourceUrl: "https://www.openstreetmap.org/copyright",
      geometrySourceName: "Synthetic OpenStreetMap route",
      geometrySourceModel: "pedestrian",
      geometryDistanceKm: 1.7,
      geometryDurationMinutes: 26,
      geometryEndpointSnapMeters: { from: 18, to: 24 },
      sourceName: "Synthetic test reference",
      note: "Synthetic browser fixture; not travel guidance.",
    }]
    await new Promise<void>((resolveWrite, rejectWrite) => {
      const transaction = db.transaction("stores", "readwrite")
      transaction.objectStore("stores").put({ ...store, id: "root" })
      transaction.oncomplete = () => resolveWrite()
      transaction.onerror = () => rejectWrite(transaction.error)
      transaction.onabort = () => rejectWrite(transaction.error)
    })
    db.close()
  })
  await page.reload()
  await expect(page.getByRole("heading", { name: "Portland family weekend · test fixture" })).toBeVisible()
  const frame = page.locator(".map-frame")
  await expect(frame).toHaveAttribute("data-map-segment-count", "3")
  const route = page.locator(".map-route-tray .route-tray-row[data-leg-id]").first()
  await expect(route).toContainText("schematic relation · not a route")
  await expect(route).toContainText("route reference")
  await activate(page, route)
  await expect(frame).toHaveAttribute("data-selected-route-geometry", "true")
  const segments = page.locator(".segment-detail")
  await expect(segments).toHaveCount(2)
  await expect(segments.nth(0).locator(".evidence-pill")).toHaveText("schematic")
  await expect(segments.nth(1).locator(".evidence-pill")).toHaveText("reference")
  await expect(segments.nth(1)).toContainText("10:05")
  await expect(segments.nth(1)).toContainText("10:31")
  await expect(segments.nth(1).locator(".geometry-source")).toContainText("routing-model estimate 26 min")
  await expect(segments.nth(1).locator(".geometry-source")).toContainText("path starts 18 m from origin and ends 24 m from destination")
  await expect(page.getByTestId("route-continuity-evidence")).toContainText("unknown place ID")
  await expect(page.getByTestId("route-continuity-evidence")).toContainText("measured endpoint gap")
  await segments.nth(1).locator(".geometry-source").scrollIntoViewIfNeeded()
  if (["chromium", "mobile-webkit"].includes(testInfo.project.name)) {
    await page.screenshot({ path: testInfo.outputPath("route-reference-snap-evidence.png") })
  }
  await activate(page, page.locator(".language-button"))
  await expect(segments.nth(1).locator(".geometry-source")).toContainText("출발지와 경로 시작점 18 m · 도착지와 경로 끝점 24 m")
})
