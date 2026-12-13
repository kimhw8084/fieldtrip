import { expect, test, type Locator, type Page } from "@playwright/test"
import AxeBuilder from "@axe-core/playwright"
import { strToU8, zipSync } from "fflate"
import { encryptPrivateBackup } from "../../src/domain/private-backup"
import { portlandFamilyTestStore, seedPortlandFamilyTrip } from "./portland-family-fixture"

async function activate(page: Page, locator: Locator) {
  const browser = page.context().browser()?.browserType().name()
  const mobileSafari = await page.evaluate(() => /iPhone|iPad|iPod/i.test(navigator.userAgent))
  if (browser === "webkit" && !mobileSafari) {
    await locator.focus()
    await locator.press("Enter")
  } else if (mobileSafari) await locator.tap()
  else await locator.click()
}

function syntheticGtfsScheduleZip() {
  const tables: Record<string, string> = {
    "agency.txt": "agency_id,agency_name,agency_url,agency_timezone\na1,Transit fixture,https://transit.example,America/Los_Angeles\n",
    "stops.txt": "stop_id,stop_name,stop_lat,stop_lon,platform_code\norigin,Fixture origin,0.001,0.001,1\nmid-stop,Fixture mid-stop,,,3\ndestination,Fixture destination,0.008,0.009,2\n",
    "routes.txt": "route_id,route_short_name,route_long_name,route_type\nr1,Fixture Line,Fixture Line,2\n",
    "translations.txt": "table_name,field_name,language,translation,record_id\nroutes,route_long_name,ko,시범 노선,r1\ntrips,trip_headsign,ko,목적지,t1\nstops,stop_name,en,Fixture origin,origin\nstops,stop_name,ko,출발 정류장,origin\nstops,stop_name,en,Fixture mid-stop,mid-stop\nstops,stop_name,ko,중간 정류장,mid-stop\nstops,stop_name,en,Fixture destination,destination\nstops,stop_name,ko,도착 정류장,destination\n",
    "trips.txt": "route_id,service_id,trip_id,trip_headsign,direction_id\nr1,weekday,t1,Fixture destination,0\n",
    "stop_times.txt": "trip_id,arrival_time,departure_time,stop_id,stop_sequence\nt1,09:10:00,09:10:00,origin,1\nt1,09:22:00,09:22:00,mid-stop,2\nt1,09:45:00,09:45:00,destination,3\n",
    "calendar.txt": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nweekday,1,1,1,1,1,1,1,20310101,20311231\n",
    "feed_info.txt": "feed_publisher_name,feed_publisher_url,feed_lang,feed_start_date,feed_end_date,feed_version\nTransit fixture,https://transit.example,en,20310101,20311231,1.0\n",
    "licenses.txt": "license_id,license_url\nCC BY 4.0,https://creativecommons.org/licenses/by/4.0/\n",
  }
  return new Uint8Array(zipSync(Object.fromEntries(Object.entries(tables).map(([name, contents]) => [name, strToU8(contents)]))))
}

function encodePolyline6(coordinates: [number, number][]) {
  let previousLatitude = 0
  let previousLongitude = 0
  const encodeDelta = (value: number) => {
    let shifted = value < 0 ? ~(value << 1) : value << 1
    let encoded = ""
    while (shifted >= 0x20) {
      encoded += String.fromCharCode((0x20 | (shifted & 0x1f)) + 63)
      shifted >>= 5
    }
    return encoded + String.fromCharCode(shifted + 63)
  }
  return coordinates.map(([longitude, latitude]) => {
    const nextLatitude = Math.round(latitude * 1_000_000)
    const nextLongitude = Math.round(longitude * 1_000_000)
    const encoded = encodeDelta(nextLatitude - previousLatitude) + encodeDelta(nextLongitude - previousLongitude)
    previousLatitude = nextLatitude
    previousLongitude = nextLongitude
    return encoded
  }).join("")
}

test("fresh install opens a blank local trip", async ({ page }) => {
  await page.goto("/")
  await expect(page.getByRole("heading", { name: "New trip" })).toBeVisible()
  await expect(page.getByTestId("empty-itinerary")).toBeVisible()
  await expect(page.locator(".activity-card")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Add first stop" })).toBeVisible()
})

test("multiple undo steps survive a reload", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "mobile-webkit", "Undo stays in the desktop toolbar; reload persistence is verified on desktop.")
  await page.goto("/")
  await seedPortlandFamilyTrip(page)
  await activate(page, page.getByRole("button", { name: "Today" }))
  const delay = page.locator(".today-actions").getByRole("button", { name: "+15 min" })
  await activate(page, delay)
  await expect(page.locator(".toast-message")).toContainText("Delay added.")
  await activate(page, delay)
  await expect(page.locator(".toast-message")).toContainText("Delay added.")

  const readDelay = () => page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolveStore, rejectDb) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
      request.onerror = () => rejectDb(request.error)
    })
    db.close()
    const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
    const scenario = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.activeScenarioId)!
    const day = (scenario.days as Array<Record<string, unknown>>)[0]
    return ((day.activities as Array<Record<string, unknown>>)[0].delayMinutes as number)
  })
  await expect.poll(readDelay).toBe(30)
  await expect(page.locator(".save-status")).toHaveAttribute("data-state", "saved")

  await page.reload()
  await expect.poll(readDelay).toBe(30)

  await activate(page, page.getByRole("button", { name: "Undo last change" }))
  await expect(page.locator(".toast-message")).toContainText("Last change undone.")
  await expect.poll(readDelay).toBe(15)
  await activate(page, page.getByRole("button", { name: "Undo last change" }))
  await expect(page.locator(".toast-message")).toContainText("Last change undone.")
  await expect.poll(readDelay).toBe(0)
})

test("the current trip can be renamed and the name survives reload", async ({ page }, testInfo) => {
  await page.goto("/")
  await seedPortlandFamilyTrip(page)
  await activate(page, page.getByRole("button", { name: /Trip tools and library|More/ }).last())
  await activate(page, page.getByRole("button", { name: "Rename trip" }))
  const nameField = page.getByRole("textbox", { name: "Trip name" })
  await nameField.fill("  Sample family weekend · test fixture  ")
  await activate(page, page.getByRole("button", { name: "Save name" }))
  await expect(page.locator(".current-trip-heading strong")).toHaveText("Sample family weekend · test fixture")
  await expect(page.locator(".save-status")).toHaveAttribute("data-state", "saved")
  await page.reload()
  await activate(page, page.getByRole("button", { name: /Trip tools and library|More/ }).last())
  await expect(page.locator(".current-trip-heading strong")).toHaveText("Sample family weekend · test fixture")
  if ((page.viewportSize()?.width ?? 1440) <= 720) {
    await expect(page.locator(".time-scrubber")).toBeHidden()
    await expect(page.locator(".map-top-controls")).toBeHidden()
    await expect(page.locator(".map-route-tray")).toBeHidden()
  }
  await page.screenshot({ path: testInfo.outputPath("renamed-trip-panel.png"), fullPage: true })
})

test("encrypted backup imports stores larger than the plain JSON import limit", async ({ page }) => {
  await page.goto("/")
  await seedPortlandFamilyTrip(page)

  const backupStore = structuredClone(portlandFamilyTestStore)
  const trip = backupStore.trips[0]
  trip.name = "Large encrypted backup · test fixture"
  trip.sourceBundles = [{
    id: "synthetic-large-source-bundle",
    label: "Synthetic oversized source payload",
    sha256: "0".repeat(64),
    importedAt: "2026-11-27T12:00:00.000Z",
    files: [{ file: "synthetic.txt", sha256: "0".repeat(64), payload: "x".repeat(10_050_000) }],
  }]
  const plaintext = JSON.stringify(backupStore)
  expect(Buffer.byteLength(plaintext)).toBeGreaterThan(10_000_000)
  const passphrase = "synthetic-large-backup-passphrase"
  const encrypted = await encryptPrivateBackup(plaintext, passphrase)
  expect(Buffer.byteLength(encrypted)).toBeLessThan(15_000_000)

  await page.locator('input.visually-hidden[type="file"]').first().setInputFiles({
    name: "large-synthetic.fieldtrip.enc.json",
    mimeType: "application/vnd.fieldtrip.encrypted+json",
    buffer: Buffer.from(encrypted),
  })
  const form = page.getByTestId("encrypted-backup-import-form")
  await form.getByLabel("Backup passphrase").fill(passphrase)
  await form.getByRole("button", { name: "Decrypt & import" }).click()

  await expect(form).toBeHidden()
  await expect(page.getByRole("heading", { name: "Large encrypted backup · test fixture" })).toBeVisible()
  await expect(page.locator(".toast-message")).toContainText("Encrypted private backup decrypted and imported")
  const restoredPayloadLength = await page.evaluate(async () => {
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
    db.close()
    const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
    const bundle = (trip.sourceBundles as Array<Record<string, unknown>>)[0]
    const file = (bundle.files as Array<Record<string, unknown>>)[0]
    return String(file.payload).length
  })
  expect(restoredPayloadLength).toBe(10_050_000)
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

test("mobile Today takes over cleanly from an open place inspector", async ({ page }, testInfo) => {
  test.skip((page.viewportSize()?.width ?? 1440) > 720, "Mobile map sheet behavior only.")
  await page.goto("/")
  await seedPortlandFamilyTrip(page)
  await activate(page, page.getByText("Example stop 1A", { exact: true }))
  await expect(page.locator(".inspector")).toBeVisible()

  await activate(page, page.getByRole("button", { name: "Today" }))
  await expect(page.locator(".inspector")).toBeHidden()
  await expect(page.locator(".today-panel")).toBeVisible()
  const viewportHeight = page.viewportSize()?.height ?? 844
  await expect.poll(() => page.locator(".plan-pane").evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThan(viewportHeight * 0.48)
  await expect.poll(() => page.locator(".plan-pane").evaluate((element) => element.getBoundingClientRect().height)).toBeLessThan(viewportHeight * 0.65)
  await expect(page.locator(".map-frame")).toBeVisible()
  await expect.poll(() => page.locator(".map-frame").evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThan(viewportHeight * 0.3)
  await expect(page.locator(".map-route-tray")).toBeHidden()
  await expect(page.locator(".time-scrubber")).toBeHidden()
  await expect(page.locator(".today-actions")).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath("mobile-today-from-open-inspector.png"), fullPage: false })

  await activate(page, page.locator(".today-actions").getByRole("button", { name: "+15 min" }))
  await expect(page.locator(".toast-message")).toContainText("Delay added.")
  const delayState = await page.evaluate(async () => {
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
    db.close()
    const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
    const active = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.activeScenarioId)!
    const baseline = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.baseScenarioId)!
    const activity = ((active.days as Array<Record<string, unknown>>)[0].activities as Array<Record<string, unknown>>)[0]
    const baselineActivity = ((baseline.days as Array<Record<string, unknown>>)[0].activities as Array<Record<string, unknown>>)[0]
    return { activeName: active.name, delayMinutes: activity.delayMinutes, baselineDelayMinutes: baselineActivity.delayMinutes }
  })
  expect(delayState).toEqual({ activeName: "Working plan", delayMinutes: 15, baselineDelayMinutes: 0 })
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
    const activities = day.activities as Array<Record<string, unknown>>
    const fromActivity = activities.find((activity) => activity.id === leg.fromActivityId)!
    const toActivity = activities.find((activity) => activity.id === leg.toActivityId)!
    const places = trip.places as Array<Record<string, unknown>>
    const destination = places.find((place) => place.id === toActivity.placeId)
    if (!destination || typeof fromActivity.placeId !== "string") throw new Error("Synthetic route fixture endpoints were not found.")
    destination.coordinate = null
    leg.segments = [first, {
      ...first,
      id: "synthetic-segment-reference",
      fromPlaceId: fromActivity.placeId,
      toPlaceId: toActivity.placeId,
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
      routeGuidanceSourceUrl: "https://example.com/operator-guidance",
      routeGuidanceSourceName: "Synthetic operator guidance",
      routeGuidanceObservedAt: "2030-03-14",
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
  const mapKey = page.getByTestId("map-geometry-key")
  await expect(mapKey.locator("summary")).toHaveText("Map key")
  await mapKey.locator("summary").focus()
  await page.keyboard.press("Enter")
  await expect(mapKey).toHaveAttribute("open", "")
  if (["chromium", "mobile-webkit"].includes(testInfo.project.name)) {
    await page.screenshot({ path: testInfo.outputPath("map-geometry-key-open.png") })
  }
  await expect(mapKey).toContainText("Verified")
  await expect(mapKey).toContainText("Reference")
  await expect(mapKey).toContainText("Schematic")
  await expect(mapKey).toContainText("Unknown")
  await expect(mapKey).toContainText("Direction")
  await expect(mapKey.locator(".map-geometry-key-item").nth(2)).toHaveAttribute("title", "Schematic connection, not a route")
  await expect(mapKey.locator(".map-geometry-key-item").nth(3)).toHaveAttribute("title", "Unknown geometry is not drawn")
  const showJourneyDetails = page.getByTestId("map-route-details-toggle")
  if (await showJourneyDetails.isVisible() && await showJourneyDetails.getAttribute("aria-expanded") !== "true") await activate(page, showJourneyDetails)
  const route = page.locator(".map-route-tray .route-tray-row[data-leg-id]").first()
  await expect(route).toContainText("schematic relation · not a route")
  await expect(route).toContainText("route reference")
  await activate(page, route)
  const routeHeadingText = (await page.locator(".inspector-head h2").innerText()).trim()
  const routeContext = page.locator(".inspector-body > .inspector-reason")
  if (await routeContext.count()) expect((await routeContext.innerText()).trim()).not.toBe(routeHeadingText)
  await expect(frame).toHaveAttribute("data-selected-route-geometry", "true")
  await expect(frame).toHaveAttribute("data-camera-target", "route")
  await expect.poll(async () => {
    const padding = JSON.parse((await frame.getAttribute("data-camera-padding")) ?? "{}") as { bottom?: number }
    return padding.bottom ?? 0
  }).toBeGreaterThan(180)
  const segments = page.locator(".segment-detail")
  await expect(segments).toHaveCount(2)
  await expect(segments.nth(0).locator(".evidence-pill")).toHaveText("schematic")
  await expect(segments.nth(1).locator(".evidence-pill")).toHaveText("reference")
  await expect(segments.nth(1)).toContainText("10:05")
  await expect(segments.nth(1)).toContainText("10:31")
  await expect(segments.nth(1).locator(".geometry-source")).toContainText("routing-model estimate 26 min")
  await expect(segments.nth(1).locator(".geometry-source")).toContainText("path starts 18 m from origin and ends 24 m from destination")
  const guidanceSource = segments.nth(1).locator("[data-testid=route-guidance-source]")
  await expect(guidanceSource.locator("a")).toHaveAttribute("href", "https://example.com/operator-guidance")
  await expect(guidanceSource.locator("time")).toHaveAttribute("datetime", "2030-03-14")
  await expect(guidanceSource).toContainText("Synthetic operator guidance")
  await expect(segments.nth(1).locator(".segment-endpoint-evidence")).toContainText("Coordinate unknown")
  await expect(segments.nth(1).locator(".segment-endpoint-evidence")).not.toContainText(/\bnull\b/i)
  await expect(page.getByTestId("route-continuity-evidence")).toContainText("unknown place ID")
  await expect(page.getByTestId("route-continuity-evidence")).toContainText("measured endpoint gap")
  await guidanceSource.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }))
  await expect(guidanceSource).toBeInViewport()
  if (["chromium", "mobile-webkit"].includes(testInfo.project.name)) {
    await page.screenshot({ path: testInfo.outputPath("route-guidance-source-evidence.png") })
  }
  await activate(page, page.locator(".language-button"))
  await expect(segments.nth(1).locator(".geometry-source")).toContainText("출발지와 경로 시작점 18 m · 도착지와 경로 끝점 24 m")
})

test("tablet route inspection keeps a map-first canvas at 1024px", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1024, height: 900 })
  await page.goto("/")
  await seedPortlandFamilyTrip(page)

  const route = page.locator(".map-route-tray .route-tray-row[data-leg-id]").first()
  await activate(page, route)
  const inspector = page.getByRole("complementary", { name: "Selected" })
  await expect(inspector).toBeVisible()

  const layout = await page.evaluate(() => {
    const workspace = document.querySelector(".workspace")?.getBoundingClientRect()
    const map = document.querySelector(".map-region")?.getBoundingClientRect()
    const inspector = document.querySelector(".inspector")?.getBoundingClientRect()
    const planPane = document.querySelector(".plan-pane")
    return {
      workspaceWidth: workspace?.width ?? 0,
      mapWidth: map?.width ?? 0,
      planPaneDisplay: planPane ? getComputedStyle(planPane).display : "missing",
      inspectorTop: inspector?.top ?? 0,
      mapTop: map?.top ?? 0,
      inspectorRight: inspector?.right ?? 0,
    }
  })

  expect(layout.planPaneDisplay).toBe("none")
  expect(layout.mapWidth).toBeGreaterThan(900)
  expect(layout.mapWidth).toBeGreaterThanOrEqual(layout.workspaceWidth - 1)
  expect(layout.inspectorTop).toBeGreaterThanOrEqual(layout.mapTop + 40)
  expect(layout.inspectorRight).toBeLessThanOrEqual(1024)
  if (testInfo.project.name === "chromium") {
    await page.screenshot({ path: testInfo.outputPath("tablet-inspector-layout.png") })
  }
})

test("a shape-less local GTFS feed shows stop points with a schematic route connection", async ({ page }, testInfo) => {
  const mobile = testInfo.project.name === "mobile-webkit"
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 })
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
    const baseline = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.baseScenarioId)!
    const day = (baseline.days as Array<Record<string, unknown>>)[0]
    day.date = "2031-06-09"
    const places = trip.places as Array<Record<string, unknown>>
    places.find((place) => place.id === "pdx-a")!.coordinate = [0.001, 0.001]
    places.find((place) => place.id === "pdx-b")!.coordinate = [0.009, 0.008]
    const leg = (day.legs as Array<Record<string, unknown>>)[0]
    leg.mode = "rail"
    leg.geometryQuality = "unknown"
    const segment = (leg.segments as Array<Record<string, unknown>>)[0]
    segment.kind = "ride"
    segment.mode = "rail"
    segment.geometry = null
    segment.geometryQuality = "unknown"
    segment.distanceKm = null
    segment.departure = null
    segment.arrival = null
    segment.durationMinutes = null
    segment.durationStatus = "unknown"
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
  if (mobile) await activate(page, page.getByRole("button", { name: "Plan", exact: true }))
  const route = mobile
    ? page.locator('.timeline .route-row[data-leg-id="pdx-walk-1-a-b"]')
    : page.locator('.map-route-tray .route-tray-row[data-leg-id="pdx-walk-1-a-b"]')
  await activate(page, route)
  const inspector = page.getByRole("complementary", { name: "Selected" })
  await activate(page, inspector.getByText("Match a local GTFS feed", { exact: true }))
  const externalRequests: string[] = []
  const pageOrigin = new URL(page.url()).origin
  page.on("request", (request) => {
    if (/^https?:/i.test(request.url()) && new URL(request.url()).origin !== pageOrigin) externalRequests.push(request.url())
  })
  const feed = syntheticGtfsScheduleZip()
  await inspector.getByLabel("GTFS ZIP").setInputFiles({ name: "synthetic-feed-without-shapes.zip", mimeType: "application/zip", buffer: Buffer.from(feed) })
  await inspector.getByLabel("I have permission to retain this feed and use its timetable and any supplied route shapes.").check()
  await activate(page, inspector.getByRole("button", { name: "Find services" }))
  const saveSchedule = inspector.getByRole("button", { name: "Save schedule reference: Fixture Line from Fixture origin to Fixture destination" })
  await expect(saveSchedule).toBeVisible()
  await expect(inspector.getByText("shape absent · 3 stops shown schematically · actual path unknown")).toBeVisible()
  await activate(page, saveSchedule)
  await expect(page.locator(".toast-message")).toContainText("Transit stops and a schematic connector saved. The actual route path is unknown; this schedule is static.")
  await expect(inspector.locator(".segment-detail")).toContainText("dotted schematic connector")
  await expect(inspector.locator(".segment-detail")).toContainText("Journey stops · 3")
  await expect(inspector.locator(".segment-detail")).toContainText("09:10")
  expect(await page.locator(".map-frame").getAttribute("data-selected-route-geometry")).toBe("true")
  const accessibility = await new AxeBuilder({ page }).include(".inspector").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
  expect(accessibility.violations.map((violation) => violation.id), JSON.stringify(accessibility.violations, null, 2)).toEqual([])
  if (testInfo.project.name === "chromium") await page.screenshot({ path: testInfo.outputPath("gtfs-schedule-route-desktop.png"), fullPage: false })
  if (mobile) await page.screenshot({ path: testInfo.outputPath("gtfs-schedule-route-mobile.png"), fullPage: false })

  const persisted = await page.evaluate(async () => {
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
    const scenarios = trip.scenarios as Array<Record<string, unknown>>
    const baseline = scenarios.find((item) => item.id === trip.baseScenarioId)!
    const working = scenarios.find((item) => item.id === trip.activeScenarioId)!
    const readSegment = (scenario: Record<string, unknown>) => ((scenario.days as Array<Record<string, unknown>>)[0].legs as Array<Record<string, unknown>>)[0].segments as Array<Record<string, unknown>>
    const baselineSegment = readSegment(baseline)[0]
    const workingSegment = readSegment(working)[0]
    db.close()
      return { baseline: { departure: baselineSegment.departure, arrival: baselineSegment.arrival, geometry: baselineSegment.geometry }, working: { departure: workingSegment.departure, arrival: workingSegment.arrival, geometry: workingSegment.geometry, geometryQuality: workingSegment.geometryQuality, transitStops: workingSegment.transitStops, durationMinutes: workingSegment.durationMinutes }, workingIsMutable: working.immutable === false }
  })
  expect(persisted.baseline).toEqual({ departure: null, arrival: null, geometry: null })
  expect(persisted.working).toMatchObject({
    departure: "09:10", arrival: "09:45", geometry: [[0.001, 0.001], [0.009, 0.008]], geometryQuality: "schematic",
    transitStops: [
      { sequence: 1, name: "Fixture origin", englishName: "Fixture origin", koreanName: "출발 정류장", platform: "1" },
      { sequence: 2, name: "Fixture mid-stop", englishName: "Fixture mid-stop", koreanName: "중간 정류장", platform: "3", coordinate: null },
      { sequence: 3, name: "Fixture destination", englishName: "Fixture destination", koreanName: "도착 정류장", platform: "2" },
    ],
    durationMinutes: 35,
  })
  expect(persisted.workingIsMutable).toBe(true)
  expect(externalRequests).toEqual([])
})

test("a shape-less local GTFS feed adds translated stop points to a transport activity without implying a route trace", async ({ page }, testInfo) => {
  const mobile = testInfo.project.name === "mobile-webkit"
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 })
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
    const baseline = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.baseScenarioId)!
    const day = (baseline.days as Array<Record<string, unknown>>)[0]
    day.date = "2031-06-09"
    const places = trip.places as Array<Record<string, unknown>>
    places.find((place) => place.id === "pdx-a")!.coordinate = [0.001, 0.001]
    places.find((place) => place.id === "pdx-b")!.coordinate = [0.009, 0.008]
    const activity = (day.activities as Array<Record<string, unknown>>).find((item) => item.id === "pdx-1-first")!
    activity.transport = {
      mode: "rail", fromPlaceId: "pdx-a", toPlaceId: "pdx-b", geometryQuality: "unknown",
      boardAt: null, exitAt: null, operatorPolicy: null, sourceUrl: null, sourceName: null, navigationUrl: null,
    }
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
  if (mobile) await activate(page, page.getByRole("button", { name: "Plan", exact: true }))
  await activate(page, page.locator('.activity-card[data-activity-id="pdx-1-first"] .activity-main'))
  const inspector = page.getByRole("complementary", { name: "Selected" })
  await activate(page, inspector.getByText("Match a local GTFS feed", { exact: true }))
  const externalRequests: string[] = []
  const pageOrigin = new URL(page.url()).origin
  page.on("request", (request) => {
    if (/^https?:/i.test(request.url()) && new URL(request.url()).origin !== pageOrigin) externalRequests.push(request.url())
  })
  const feed = syntheticGtfsScheduleZip()
  await inspector.getByLabel("GTFS ZIP").setInputFiles({ name: "synthetic-feed-without-shapes.zip", mimeType: "application/zip", buffer: Buffer.from(feed) })
  await inspector.getByLabel("I have permission to retain this feed and use its timetable and any supplied route shapes.").check()
  await activate(page, inspector.getByRole("button", { name: "Find services" }))
  const saveSchedule = inspector.getByRole("button", { name: "Save schedule reference: Fixture Line from Fixture origin to Fixture destination" })
  await expect(saveSchedule).toBeVisible()
  await activate(page, saveSchedule)
  await expect(page.locator(".toast-message")).toContainText("Transit stops and a schematic connector saved. The actual route path is unknown; this schedule is static.")
  await activate(page, inspector.locator(".operator-schedule-editor > summary"))
  await expect(inspector.locator(".operator-schedule-editor > summary")).toContainText("Static · verified")
  await expect(inspector.locator(".operator-schedule-saved")).toContainText("09:10")
  await expect(inspector.locator(".operator-schedule-saved")).toContainText("09:45")
  const stopSequence = page.getByTestId("activity-transit-stop-sequence")
  await expect(stopSequence).toContainText("Stops · 3")
  await expect(stopSequence).toContainText("BOARD")
  await expect(stopSequence).toContainText("EXIT")
  await expect(stopSequence).toContainText("Platform 1")
  await expect(stopSequence).toContainText("Fixture mid-stop")
  await expect(stopSequence).toContainText("map point unknown")
  await stopSequence.scrollIntoViewIfNeeded()
  if (testInfo.project.name === "chromium") await page.screenshot({ path: testInfo.outputPath("gtfs-activity-stops-desktop.png"), fullPage: false })
  if (mobile) await page.screenshot({ path: testInfo.outputPath("gtfs-activity-stops-mobile.png"), fullPage: false })
  const accessibility = await new AxeBuilder({ page }).include(".inspector").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
  expect(accessibility.violations.map((violation) => violation.id), JSON.stringify(accessibility.violations, null, 2)).toEqual([])
  if (testInfo.project.name === "chromium") await page.screenshot({ path: testInfo.outputPath("gtfs-activity-schedule-desktop.png"), fullPage: false })
  if (mobile) await page.screenshot({ path: testInfo.outputPath("gtfs-activity-schedule-mobile.png"), fullPage: false })
  await activate(page, page.locator(".language-button"))
  await expect(stopSequence).toContainText("정류장 · 3")
  await expect(stopSequence).toContainText("출발 정류장")
  await expect(stopSequence).toContainText("중간 정류장")
  await expect(stopSequence).toContainText("도착 정류장")
  await expect(stopSequence).toContainText("승강장 1")

  const persisted = await page.evaluate(async () => {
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
    const scenarios = trip.scenarios as Array<Record<string, unknown>>
    const baseline = scenarios.find((item) => item.id === trip.baseScenarioId)!
    const working = scenarios.find((item) => item.id === trip.activeScenarioId)!
    const findActivity = (scenario: Record<string, unknown>) => (scenario.days as Array<{ activities: Array<Record<string, unknown>> }>).flatMap((day) => day.activities).find((item) => item.id === "pdx-1-first")!
    const original = findActivity(baseline)
    const current = findActivity(working)
    const transport = current.transport as Record<string, unknown>
    const evidence = trip.evidence as Array<Record<string, unknown>>
    const attachedEvidence = (current.evidenceIds as string[]).map((id) => evidence.find((item) => item.id === id)).filter(Boolean)
    const segments = (current.segments as Array<Record<string, unknown>> | undefined) ?? []
    db.close()
    return {
      geometryQuality: transport.geometryQuality,
      schedule: transport.operatorSchedule,
      geometrySegmentCount: segments.filter((segment) => Array.isArray(segment.geometry) && segment.geometry.length > 1).length,
      segmentGeometryQuality: segments[0]?.geometryQuality,
      transitStopCount: (segments[0]?.transitStops as Array<unknown> | undefined)?.length ?? 0,
      scheduleEvidenceStatus: attachedEvidence.find((item) => typeof item?.field === "string" && item.field.startsWith("transport.schedule."))?.status,
      geometryEvidenceCount: attachedEvidence.filter((item) => item?.field === "transport_geometry").length,
      immutableBaseline: baseline.id !== working.id && baseline.immutable === true && JSON.stringify(original) !== JSON.stringify(findActivity(working)),
    }
  })
  expect(persisted).toMatchObject({
    geometryQuality: "schematic",
    schedule: { departure: "09:10", arrival: "09:45", durationMinutes: 35, boardAt: "Fixture origin · 1", exitAt: "Fixture destination · 2" },
    geometrySegmentCount: 1,
    segmentGeometryQuality: "schematic",
    transitStopCount: 3,
    scheduleEvidenceStatus: "verified",
    geometryEvidenceCount: 0,
    immutableBaseline: true,
  })
  expect(externalRequests).toEqual([])
})

test("local route references are applied to a working plan without changing the baseline", async ({ page }) => {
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
    const scenarios = trip.scenarios as Array<Record<string, unknown>>
    const baseline = scenarios.find((item) => item.id === trip.activeScenarioId)!
    const leg = ((baseline.days as Array<Record<string, unknown>>)[0].legs as Array<Record<string, unknown>>)[0]
    const segment = (leg.segments as Array<Record<string, unknown>>)[0]
    leg.legacySource = { sourceRouteId: "synthetic-route-1", sourceRouteIndex: 0 }
    leg.geometryQuality = "unknown"
    segment.fromPlaceId = "pdx-a"
    segment.toPlaceId = "pdx-b"
    segment.geometry = null
    segment.geometryQuality = "unknown"
    const metroLeg = structuredClone(leg)
    metroLeg.id = "synthetic-metro-leg"
    metroLeg.mode = "metro"
    metroLeg.label = "Synthetic metro stop connection"
    metroLeg.legacySource = { sourceRouteId: "synthetic-metro-route-1", sourceRouteIndex: 1 }
    const metroSegment = (metroLeg.segments as Array<Record<string, unknown>>)[0]
    metroSegment.id = "synthetic-metro-segment"
    metroSegment.mode = "metro"
    metroSegment.kind = "ride"
    metroSegment.geometry = null
    metroSegment.geometryQuality = "unknown"
    ;((baseline.days as Array<Record<string, unknown>>)[0].legs as Array<Record<string, unknown>>).push(metroLeg)
    const preservedWorking = structuredClone(baseline) as Record<string, unknown>
    preservedWorking.id = "existing-working-plan"
    preservedWorking.name = "Working plan"
    preservedWorking.immutable = false
    scenarios.push(preservedWorking)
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
  await activate(page, page.getByRole("button", { name: /Trip tools and library|More/ }).last())

  const routePackage = {
    schema: "fieldtrip-local-route-references/v1",
    source: {
      name: "Synthetic walking network",
      url: "https://example.com/synthetic-map",
      dataUrl: "https://example.com/synthetic-map.pbf",
      copyright: "© OpenStreetMap contributors",
      license: "ODbL-1.0",
      licenseUrl: "https://www.openstreetmap.org/copyright",
      osmReplicationTimestamp: "2026-01-01T00:00:00Z",
      pbfSha256: "a".repeat(64),
      routingGraphManifestSha256: "b".repeat(64),
      routingEngine: "Synthetic routing fixture",
      profile: "mixed",
      method: "Synthetic test data only.",
      limits: "Not travel guidance.",
    },
    references: [{
      date: "2027-03-11",
      sourceRouteIndex: 0,
      sourceRouteId: "synthetic-route-1",
      fromPlaceId: "pdx-a",
      toPlaceId: "pdx-b",
      mode: "walk",
      geometryQuality: "reference",
      geometryModel: "pedestrian",
      coordinates: [[-122.681, 45.520], [-122.685, 45.524]],
      geometryDistanceKm: 1.2,
      geometryDurationMinutes: 16,
      endpointSnapMeters: { from: 18, to: 24 },
      endpointSources: {
        from: { kind: "package_sourced_point", coordinateStatus: "sourced_representative_point" },
        to: { kind: "package_sourced_point", coordinateStatus: "sourced_representative_point" },
      },
    }, {
      date: "2027-03-11",
      sourceRouteIndex: 1,
      sourceRouteId: "synthetic-metro-route-1",
      fromPlaceId: "pdx-a",
      toPlaceId: "pdx-b",
      mode: "metro",
      geometryQuality: "reference",
      geometryDirection: "forward",
      geometryModel: "transit",
      coordinates: [[10, 10], [10.01, 10.01]],
      endpointSnapMeters: { from: 0, to: 0 },
      endpointSources: {
        from: { kind: "osm_route_relation_stop", osmNodeId: "1001", routeRelationId: "relation:synthetic-metro" },
        to: { kind: "osm_route_relation_stop", osmNodeId: "1002", routeRelationId: "relation:synthetic-metro" },
      },
      routeRelation: {
        id: "relation:synthetic-metro",
        name: "Synthetic Metro",
        ref: "M1",
        operator: "Synthetic Transit",
        routeType: "subway",
        directionInItinerary: "forward",
        orderedStops: ["Sourced Origin Station", "Sourced Exit Station"],
        transitStops: [
          { id: "osm-node:1001", sequence: 1, name: "Sourced Origin Station", localName: null, coordinate: [10, 10], coordinateQuality: "reference", sourceUrl: "https://www.openstreetmap.org/node/1001", sourceName: "OSM station node", sourceRevision: "test-only", attribution: "© OpenStreetMap contributors", license: "ODbL 1.0" },
          { id: "osm-node:1002", sequence: 2, name: "Sourced Exit Station", localName: null, coordinate: [10.01, 10.01], coordinateQuality: "reference", sourceUrl: "https://www.openstreetmap.org/node/1002", sourceName: "OSM station node", sourceRevision: "test-only", attribution: "© OpenStreetMap contributors", license: "ODbL 1.0" },
        ],
        sourceUrl: "https://www.openstreetmap.org/relation/1000",
      },
    }],
  }
  await page.getByLabel("Import local route references").setInputFiles({
    name: "synthetic-route-references.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(routePackage)),
  })
  await expect(page.locator(".local-route-reference-import [role=status]")).toContainText("Local OSM references · 2 added")

  const saved = await page.evaluate(async () => {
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
    db.close()
    const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
    const scenarios = trip.scenarios as Array<Record<string, unknown>>
    const baseline = scenarios.find((item) => item.id === trip.baseScenarioId)!
    const working = scenarios.find((item) => item.id === trip.activeScenarioId)!
    const preservedWorking = scenarios.find((item) => item.id === "existing-working-plan")!
    const baselineLeg = ((baseline.days as Array<Record<string, unknown>>)[0].legs as Array<Record<string, unknown>>)[0]
    const workingLeg = ((working.days as Array<Record<string, unknown>>)[0].legs as Array<Record<string, unknown>>)[0]
    const preservedLeg = ((preservedWorking.days as Array<Record<string, unknown>>)[0].legs as Array<Record<string, unknown>>)[0]
    const baselineSegment = (baselineLeg.segments as Array<Record<string, unknown>>)[0]
    const workingSegment = (workingLeg.segments as Array<Record<string, unknown>>)[0]
    const preservedSegment = (preservedLeg.segments as Array<Record<string, unknown>>)[0]
    const getMetroSegment = (scenario: Record<string, unknown>) => {
      const day = (scenario.days as Array<Record<string, unknown>>)[0]
      const metroLeg = (day.legs as Array<Record<string, unknown>>).find((item) => item.id === "synthetic-metro-leg")!
      return (metroLeg.segments as Array<Record<string, unknown>>)[0]
    }
    const baselineMetroSegment = getMetroSegment(baseline)
    const workingMetroSegment = getMetroSegment(working)
    const preservedMetroSegment = getMetroSegment(preservedWorking)
    return {
      baseline: { immutable: baseline.immutable, quality: baselineSegment.geometryQuality, geometry: baselineSegment.geometry },
      working: { name: working.name, immutable: working.immutable, quality: workingSegment.geometryQuality, geometry: workingSegment.geometry, source: workingSegment.geometrySourceUrl, duration: workingSegment.durationMinutes },
      preserved: { name: preservedWorking.name, quality: preservedSegment.geometryQuality, geometry: preservedSegment.geometry },
      metro: {
        baseline: { quality: baselineMetroSegment.geometryQuality, geometry: baselineMetroSegment.geometry },
        working: { quality: workingMetroSegment.geometryQuality, geometry: workingMetroSegment.geometry, source: workingMetroSegment.geometrySourceUrl, direction: workingMetroSegment.geometryDirection, distance: workingMetroSegment.geometryDistanceKm, duration: workingMetroSegment.geometryDurationMinutes },
        preserved: { quality: preservedMetroSegment.geometryQuality, geometry: preservedMetroSegment.geometry },
      },
    }
  })
  expect(saved.baseline).toEqual({ immutable: true, quality: "unknown", geometry: null })
  expect(saved.working).toMatchObject({ name: "Working plan", immutable: false, quality: "reference", geometry: [[-122.681, 45.52], [-122.685, 45.524]], source: "https://example.com/synthetic-map", duration: 12 })
  expect(saved.preserved).toEqual({ name: "Working plan", quality: "unknown", geometry: null })
  expect(saved.metro.baseline).toEqual({ quality: "unknown", geometry: null })
  expect(saved.metro.working).toEqual({ quality: "reference", geometry: [[10, 10], [10.01, 10.01]], source: "https://www.openstreetmap.org/relation/1000", direction: "forward", distance: null, duration: null })
  expect(saved.metro.preserved).toEqual({ quality: "unknown", geometry: null })
})

test.describe("travel intelligence interactions", () => {
test.use({ serviceWorkers: "block" })

test("selected place resolution automatically refreshes only the affected walking connection", async ({ page }, testInfo) => {
  const resolverQueries: string[] = []
  const routeRequests: [number, number][][] = []
  const installMockResolvers = async (origin: string) => {
    const resolverEndpoint = `${origin}/mock-nominatim`
    const routerEndpoint = `${origin}/mock-router`
    await page.route(`${resolverEndpoint}/search**`, async (route) => {
    if (route.request().method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, OPTIONS", "access-control-allow-headers": "accept" } })
      return
    }
    const url = new URL(route.request().url())
    resolverQueries.push(url.searchParams.get("q") ?? "")
    await route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: [{
      osm_type: "node", osm_id: 123, lon: -122.667, lat: 45.515,
      display_name: "Example Children's Museum, Portland", category: "tourism", type: "museum",
    }] })
    })
    await page.route(`${routerEndpoint}/route`, async (route) => {
    if (route.request().method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type" } })
      return
    }
    const body = route.request().postDataJSON() as { locations: { lon: number; lat: number }[] }
    const coordinates = body.locations.map(({ lon, lat }) => [lon, lat] as [number, number])
    routeRequests.push(coordinates)
    await route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: { trip: { legs: [{ shape: encodePolyline6(coordinates), summary: { time: 780, length: 1.3 } }] } } })
    })
    return { resolverEndpoint, routerEndpoint }
  }

  await page.goto("/")
  await seedPortlandFamilyTrip(page)
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolveStore, rejectDb) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
      request.onerror = () => rejectDb(request.error)
    })
    const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
    const place = (trip.places as Array<Record<string, unknown>>).find((item) => item.id === "pdx-c")!
    place.coordinate = null
    await new Promise<void>((resolveWrite, rejectDb) => {
      const transaction = db.transaction("stores", "readwrite")
      transaction.objectStore("stores").put({ ...store, id: "root" })
      transaction.oncomplete = () => resolveWrite()
      transaction.onerror = () => rejectDb(transaction.error)
      transaction.onabort = () => rejectDb(transaction.error)
    })
    db.close()
  })
  await page.reload()
  const { resolverEndpoint, routerEndpoint } = await installMockResolvers(new URL(page.url()).origin)
  const workflowStartedAt = Date.now()
  await activate(page, page.getByRole("button", { name: /Trip tools and library|More/ }).last())
  await page.getByLabel("Route provider endpoint URL").fill(routerEndpoint)
  await activate(page, page.getByRole("button", { name: "Save route provider" }))
  await page.getByLabel("Place resolver endpoint URL").fill(resolverEndpoint)
  await activate(page, page.getByRole("button", { name: "Save geocoder" }))
  await page.getByRole("checkbox", { name: /Automatically refresh affected walks/ }).check()
  await page.screenshot({ path: testInfo.outputPath("place-resolution-and-route-batch.png"), fullPage: true })

  await activate(page, page.getByRole("button", { name: "Find 1 unresolved place" }))
  await expect(page.getByText("Saved 1 unique name match as unverified reference point.")).toBeVisible()
  await expect(page.getByText("No ambiguous place matches remain.")).toBeVisible()
  await expect(page.locator(".toast-message")).toContainText("Walking references · 4 saved")

  expect(resolverQueries.some((query) => query.includes("Example Children's Museum"))).toBe(true)
  expect(routeRequests.map((coordinates) => JSON.stringify(coordinates)).sort()).toEqual([
    [[-122.685, 45.524], [-122.667, 45.515]],
    [[-122.667, 45.515], [-122.681, 45.52]],
    [[-122.673, 45.53], [-122.667, 45.515]],
    [[-122.667, 45.515], [-122.681, 45.52]],
  ].map((coordinates) => JSON.stringify(coordinates)).sort())
  const saved = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolveStore, rejectDb) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
      request.onerror = () => rejectDb(request.error)
    })
    db.close()
    const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
    const place = (trip.places as Array<Record<string, unknown>>).find((item) => item.id === "pdx-c")!
    const scenarios = trip.scenarios as Array<Record<string, unknown>>
    const baseline = scenarios.find((item) => item.id === trip.baseScenarioId)!
    const active = scenarios.find((item) => item.id === trip.activeScenarioId)!
    const baselineDay = (baseline.days as Array<Record<string, unknown>>)[0]
    const activeDay = (active.days as Array<Record<string, unknown>>)[0]
    const baselineLegs = (baseline.days as Array<Record<string, unknown>>).flatMap((item) => item.legs as Array<Record<string, unknown>>)
    const activeLegs = (active.days as Array<Record<string, unknown>>).flatMap((item) => item.legs as Array<Record<string, unknown>>)
    const hasReference = (leg: Record<string, unknown>) => (leg.segments as Array<Record<string, unknown>>).some((segment) => segment.geometryQuality === "reference" && Array.isArray(segment.geometry))
    const baselineLeg = ((baselineDay.legs as Array<Record<string, unknown>>).find((item) => item.id === "pdx-walk-1-b-c"))!
    const activeLeg = ((activeDay.legs as Array<Record<string, unknown>>).find((item) => item.id === "pdx-walk-1-b-c"))!
    const activeSegment = (activeLeg.segments as Array<Record<string, unknown>>)[0]
    return {
      coordinate: place.coordinate,
      evidence: (place.evidence as Array<Record<string, unknown>>).find((item) => item.field === "coordinate"),
      baseline: { immutable: baseline.immutable, quality: baselineLeg.geometryQuality, geometry: (baselineLeg.segments as Array<Record<string, unknown>>)[0].geometry, routeReferences: baselineLegs.filter(hasReference).length, totalRouteLegs: baselineLegs.length },
      active: { name: active.name, immutable: active.immutable, quality: activeLeg.geometryQuality, geometry: activeSegment.geometry, source: activeSegment.geometrySourceUrl, duration: activeSegment.geometryDurationMinutes, routeReferences: activeLegs.filter(hasReference).length, totalRouteLegs: activeLegs.length },
    }
  })
  expect(saved).toMatchObject({
    coordinate: [-122.667, 45.515],
    evidence: { sourceUrl: "https://www.openstreetmap.org/node/123", status: "unverified" },
    baseline: { immutable: true, quality: "schematic", routeReferences: 0, totalRouteLegs: 10 },
    active: { name: "Working plan", immutable: false, quality: "reference", source: `${routerEndpoint}/route`, duration: 13, routeReferences: 4, totalRouteLegs: 10 },
  })
  expect((saved.baseline as { geometry: unknown }).geometry).toEqual([[-122.685, 45.524], [-122.667, 45.515]])
  const elapsedMs = Date.now() - workflowStartedAt
  testInfo.annotations.push({
    type: "travel-intelligence-measurement",
    description: `Synthetic 5-day trip: 0/10 to 4/10 route references; 7 owner actions after trip open; ${elapsedMs} ms browser elapsed with local mocked providers.`,
  })
})

test("builds all ready walking routes across the active trip in one batch", async ({ page }) => {
  const routeRequests: [number, number][][] = []
  await page.goto("/")
  await seedPortlandFamilyTrip(page)
  const routerEndpoint = `${new URL(page.url()).origin}/mock-trip-router`
  await page.route(`${routerEndpoint}/route`, async (route) => {
    const body = route.request().postDataJSON() as { locations: { lon: number; lat: number }[] }
    const coordinates = body.locations.map(({ lon, lat }) => [lon, lat] as [number, number])
    routeRequests.push(coordinates)
    await route.fulfill({ json: { trip: { legs: [{ shape: encodePolyline6(coordinates), summary: { time: 780, length: 1.3 } }] } } })
  })

  await activate(page, page.getByRole("button", { name: /Trip tools and library|More/ }).last())
  await page.getByLabel("Route provider endpoint URL").fill(routerEndpoint)
  await activate(page, page.getByRole("button", { name: "Save route provider" }))
  const buildAll = page.getByRole("button", { name: "Build all 10 ready walks" })
  await expect(buildAll).toBeEnabled()
  await activate(page, buildAll)
  await expect(page.locator(".walking-route-batch [role=status]")).toContainText("10 saved")
  expect(routeRequests).toHaveLength(10)

  const saved = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolveStore, rejectDb) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
      request.onerror = () => rejectDb(request.error)
    })
    db.close()
    const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
    const scenarios = trip.scenarios as Array<Record<string, unknown>>
    const baseline = scenarios.find((item) => item.id === trip.baseScenarioId)!
    const active = scenarios.find((item) => item.id === trip.activeScenarioId)!
    const countReferences = (scenario: Record<string, unknown>) => (scenario.days as Array<Record<string, unknown>>).map((day) => (day.legs as Array<Record<string, unknown>>).flatMap((leg) => leg.segments as Array<Record<string, unknown>>).filter((segment) => segment.geometryQuality === "reference" && Array.isArray(segment.geometry)).length)
    return { baseline: countReferences(baseline), active: countReferences(active), immutable: baseline.immutable, activeImmutable: active.immutable }
  })
  expect(saved).toEqual({ baseline: [0, 0, 0, 0, 0], active: [2, 2, 2, 2, 2], immutable: true, activeImmutable: false })
})

test("skipping a stop automatically routes the new connection", async ({ page }) => {
  const routeRequests: [number, number][][] = []
  await page.goto("/")
  await seedPortlandFamilyTrip(page)
  const routerEndpoint = `${new URL(page.url()).origin}/mock-router`
  await page.route(`${routerEndpoint}/route`, async (route) => {
    if (route.request().method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type" } })
      return
    }
    const body = route.request().postDataJSON() as { locations: { lon: number; lat: number }[] }
    const coordinates = body.locations.map(({ lon, lat }) => [lon, lat] as [number, number])
    routeRequests.push(coordinates)
    await route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: { trip: { legs: [{ shape: encodePolyline6(coordinates), summary: { time: 1020, length: 1.7 } }] } } })
  })

  await activate(page, page.getByRole("button", { name: /Trip tools and library|More/ }).last())
  await page.getByLabel("Route provider endpoint URL").fill(routerEndpoint)
  await activate(page, page.getByRole("button", { name: "Save route provider" }))
  await page.getByRole("checkbox", { name: /Automatically refresh affected walks/ }).check()
  await activate(page, page.locator(".brand"))

  await activate(page, page.locator('.activity-card[data-activity-id="pdx-1-second"]').getByRole("button", { name: "Skip" }))
  await expect(page.locator(".toast-message")).toContainText("Walking references · 1 saved")
  expect(routeRequests).toEqual([[[-122.681, 45.52], [-122.667, 45.515]]])
  await expect(page.locator('.activity-card[data-activity-id="pdx-1-second"]')).toHaveAttribute("data-status", "skipped")
  await expect(page.locator('.route-row[data-leg-id="reconnect:pdx-1-first:pdx-1-third"]')).toContainText(/walk · walk/i)
})
})

test.describe("lazy panel recovery", () => {
  test.use({ serviceWorkers: "block" })

  test("an app update offers a deliberate reload without hiding the trip", async ({ page }) => {
    await page.goto("/")
    await seedPortlandFamilyTrip(page)
    await page.evaluate(() => window.dispatchEvent(new Event("fieldtrip:app-update-ready")))

    await expect(page.getByRole("button", { name: "Reload to update" })).toBeVisible()
    await expect(page.getByRole("heading", { name: "Portland family weekend · test fixture" })).toBeVisible()
  })

  test("a missing tools chunk leaves the trip usable with a clear reload action", async ({ page }) => {
    await page.route(/\/assets\/MorePanel-[^/]+\.js$/, (route) => route.fulfill({
      status: 503,
      contentType: "text/javascript",
      body: "throw new Error('Synthetic missing chunk')",
    }))
    await page.goto("/")
    await seedPortlandFamilyTrip(page)
    await activate(page, page.getByRole("button", { name: /Trip tools and library|More/ }).last())

    await expect(page.getByRole("heading", { name: "Trip tools couldn't load" })).toBeVisible()
    await expect(page.getByRole("button", { name: "Reload Fieldtrip" })).toBeVisible()
    await expect(page.locator(".app-shell")).toBeVisible()
  })
})

test("attached GeoJSON point sources resolve exact places without an external provider", async ({ page }, testInfo) => {
  await page.goto("/")
  await seedPortlandFamilyTrip(page)
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolveStore, rejectDb) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
      request.onerror = () => rejectDb(request.error)
    })
    const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
    const place = (trip.places as Array<Record<string, unknown>>).find((item) => item.id === "pdx-c")!
    place.coordinate = null
    place.coordinateKind = null
    await new Promise<void>((resolveWrite, rejectDb) => {
      const transaction = db.transaction("stores", "readwrite")
      transaction.objectStore("stores").put({ ...store, id: "root" })
      transaction.oncomplete = () => resolveWrite()
      transaction.onerror = () => rejectDb(transaction.error)
      transaction.onabort = () => rejectDb(transaction.error)
    })
    db.close()
  })
  await page.reload()
  await activate(page, page.getByRole("button", { name: /Trip tools and library|More/ }).last())
  await activate(page, page.getByRole("button", { name: "Add source file" }))
  await page.locator('input[aria-label="Add a source file"]').setInputFiles({
    name: "point-references.geojson",
    mimeType: "application/geo+json",
    buffer: Buffer.from(JSON.stringify({
      type: "FeatureCollection",
      features: [{
        type: "Feature", id: "museum-point",
        geometry: { type: "Point", coordinates: [-122.667, 45.515] },
        properties: { name: "Example Children's Museum", source: "https://official.example/museum", source_note: "Official venue point; entrance not confirmed.", map: "https://www.google.com/maps/search/?api=1" },
      }],
    })),
  })
  await expect(page.locator(".toast-message")).toContainText("Attached 1 source files")
  await activate(page, page.getByRole("button", { name: "Find 1 unresolved place" }))
  await expect(page.getByText("Saved 1 unique name match as unverified reference point.")).toBeVisible()
  await expect(page.getByText("No ambiguous place matches remain.")).toBeVisible()
  const saved = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolveStore, rejectDb) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
      request.onerror = () => rejectDb(request.error)
    })
    db.close()
    const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
    const place = (trip.places as Array<Record<string, unknown>>).find((item) => item.id === "pdx-c")!
    const evidence = (place.evidence as Array<Record<string, unknown>>).find((item) => item.field === "coordinate")!
    const baseline = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.baseScenarioId)!
    return {
      coordinate: place.coordinate,
      coordinateKind: place.coordinateKind,
      evidenceStatus: evidence.status,
      evidenceSource: evidence.sourceUrl,
      evidenceNotesLocalHash: String(evidence.note).includes("point-references.geojson") && String(evidence.note).includes("SHA-256"),
      evidenceRetainsSourceNote: String(evidence.note).includes("Source note (unverified): Official venue point; entrance not confirmed."),
      sourceBundleCount: (trip.sourceBundles as unknown[]).length,
      baselineImmutable: baseline.immutable,
    }
  })
  expect(saved).toEqual({
    coordinate: [-122.667, 45.515],
    coordinateKind: "representative_point",
    evidenceStatus: "unverified",
    evidenceSource: "https://official.example/museum",
    evidenceNotesLocalHash: true,
    evidenceRetainsSourceNote: true,
    sourceBundleCount: 1,
    baselineImmutable: true,
  })
  if (testInfo.project.name === "chromium") await page.screenshot({ path: testInfo.outputPath("local-geojson-place-resolution.png"), fullPage: true })
})

test("keeps source uncertainty visible during manual place-candidate review", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/")
  await seedPortlandFamilyTrip(page)
  const languageButton = page.locator(".language-button")
  if ((await languageButton.innerText()).trim() === "EN") await activate(page, languageButton)
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolveStore, rejectDb) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
      request.onerror = () => rejectDb(request.error)
    })
    const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
    const place = (trip.places as Array<Record<string, unknown>>).find((item) => item.id === "pdx-c")!
    place.coordinate = null
    place.coordinateKind = null
    await new Promise<void>((resolveWrite, rejectDb) => {
      const transaction = db.transaction("stores", "readwrite")
      transaction.objectStore("stores").put({ ...store, id: "root" })
      transaction.oncomplete = () => resolveWrite()
      transaction.onerror = () => rejectDb(transaction.error)
      transaction.onabort = () => rejectDb(transaction.error)
    })
    db.close()
  })
  await page.reload()
  await activate(page, page.getByRole("button", { name: /Trip tools and library|More/ }).last())
  await activate(page, page.getByRole("button", { name: "Add source file" }))
  await page.locator('input[aria-label="Add a source file"]').setInputFiles({
    name: "ambiguous-point-references.geojson",
    mimeType: "application/geo+json",
    buffer: Buffer.from(JSON.stringify({
      type: "FeatureCollection",
      features: [
        { type: "Feature", id: "venue-point", geometry: { type: "Point", coordinates: [-122.667, 45.515] }, properties: { name: "Example Children's Museum", source_note: "Reference point only; visitor entrance not confirmed." } },
        { type: "Feature", id: "nearby-point", geometry: { type: "Point", coordinates: [-122.666, 45.516] }, properties: { name: "Example Children's Museum", source_note: "Nearby candidate; not independently verified." } },
      ],
    })),
  })
  await expect(page.locator(".toast-message")).toContainText("Attached 1 source files")
  await activate(page, page.getByRole("button", { name: /Find 1 unresolved place/ }))
  await expect(page.locator(".toast-message")).toHaveCount(0)
  const candidateReview = page.locator(".place-resolution-group")
  await expect(candidateReview).toContainText("Needs review")
  await expect(candidateReview.locator(".place-resolution-candidate")).toHaveCount(2)
  const venueCandidate = candidateReview.locator(".place-resolution-candidate").filter({ hasText: "Reference point only; visitor entrance not confirmed." })
  await expect(venueCandidate).toHaveCount(1)
  await expect(venueCandidate.locator(".place-source-note")).toContainText("Source note · unverified: Reference point only; visitor entrance not confirmed.")
  if (testInfo.project.name === "chromium") await page.screenshot({ path: testInfo.outputPath("source-note-candidate-review-mobile.png"), fullPage: true })
  await activate(page, venueCandidate.locator("button"))
  const selected = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<Record<string, unknown>>((resolveStore, rejectDb) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result as Record<string, unknown>)
      request.onerror = () => rejectDb(request.error)
    })
    db.close()
    const trip = (store.trips as Array<Record<string, unknown>>).find((item) => item.id === store.activeTripId)!
    const place = (trip.places as Array<Record<string, unknown>>).find((item) => item.id === "pdx-c")!
    const evidence = (place.evidence as Array<Record<string, unknown>>).find((item) => item.field === "coordinate")!
    return { coordinate: place.coordinate, evidenceStatus: evidence.status, notePreserved: String(evidence.note).includes("Source note (unverified): Reference point only; visitor entrance not confirmed.") }
  })
  expect(selected).toEqual({ coordinate: [-122.667, 45.515], evidenceStatus: "unverified", notePreserved: true })
})

test("service-worker upgrade removes the previous shell cache before claiming the new shell", async ({ page }) => {
  await page.goto("/")
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.reload()
  await page.evaluate(() => navigator.serviceWorker.ready)
  const upgrade = await page.evaluate(async () => {
    const scope = new URL("./", location.href)
    const existing = await navigator.serviceWorker.getRegistration()
    if (existing) await existing.unregister()
    const oldCache = await caches.open("fieldtrip-shell-v3")
    await oldCache.put(new URL("obsolete-shell-marker", scope), new Response("old shell"))
    const workerUrl = new URL("sw.js", scope)
    workerUrl.searchParams.set("upgrade-check", String(Date.now()))
    const registration = await navigator.serviceWorker.register(workerUrl, { scope: scope.pathname })
    await new Promise<void>((resolve, reject) => {
      const worker = registration.installing
      if (!worker) return reject(new Error("New service worker did not start"))
      if (worker.state === "activated") return resolve()
      worker.addEventListener("statechange", () => {
        if (worker.state === "activated") resolve()
        if (worker.state === "redundant") reject(new Error("New service worker became redundant"))
      })
    })
    await navigator.serviceWorker.ready
    await new Promise<void>((resolve) => {
      if (navigator.serviceWorker.controller) return resolve()
      navigator.serviceWorker.addEventListener("controllerchange", () => resolve(), { once: true })
    })
    const cacheNames = await caches.keys()
    const currentCacheName = cacheNames.find((name) => name.startsWith("fieldtrip-shell-") && name !== "fieldtrip-shell-v3")
    if (!currentCacheName) throw new Error(`Updated shell cache missing: ${cacheNames.join(", ")}`)
    const currentCache = await caches.open(currentCacheName)
    const currentRequests = await currentCache.keys()
    return {
      cacheNames,
      currentRootCached: currentRequests.some((request) => new URL(request.url).pathname === scope.pathname),
      currentCacheName,
      currentCachePaths: currentRequests.map((request) => new URL(request.url).pathname),
      oldMarkerRemoved: !cacheNames.includes("fieldtrip-shell-v3"),
      controlled: Boolean(navigator.serviceWorker.controller),
    }
  })
  expect(upgrade.currentCacheName).toMatch(/^fieldtrip-shell-[a-f0-9]{16}$/)
  expect(upgrade.cacheNames).not.toContain("fieldtrip-shell-v3")
  expect(upgrade.currentRootCached, JSON.stringify(upgrade.currentCachePaths)).toBe(true)
  expect(upgrade.oldMarkerRemoved).toBe(true)
  expect(upgrade.controlled).toBe(true)
  await expect(page.getByRole("button", { name: "Reload to update" })).toBeVisible()
})
