import { expect, test, type Locator, type Page } from "@playwright/test"
import AxeBuilder from "@axe-core/playwright"
import { createHash } from "node:crypto"
import { readFileSync, statSync } from "node:fs"
import { deflateSync } from "node:zlib"
import { resolve } from "node:path"
import { strToU8, zipSync } from "fflate"
import { findMlitRailRouteCandidates, type MlitRailNetwork, type MlitRailStation } from "../../src/domain/mlit-rail"
import { seedLegacyRegressionTrip } from "./legacy-regression-fixture"
import { seedPortlandFamilyTrip } from "./portland-family-fixture"

const localMapPackPath = process.env.FIELDTRIP_LOCAL_MAP_PACK
const localMapPackAttribution = process.env.FIELDTRIP_LOCAL_MAP_ATTRIBUTION ?? "© OpenStreetMap contributors; ESA WorldCover (CC BY 4.0); Protomaps Basemap"
const basemapRequestCounts = new WeakMap<Page, () => number>()

function uniqueMetroStationPair() {
  const network = JSON.parse(readFileSync(new URL("../../public/data/mlit-hokkaido-rail.json", import.meta.url), "utf8")) as MlitRailNetwork
  const lines = new Map<string, MlitRailStation[]>()
  for (const station of network.stations.filter((item) => item.category === "16" && item.coordinates.length)) {
    const key = `${station.operator}\u001f${station.line}`
    const current = lines.get(key) ?? []
    if (!current.some((item) => item.name === station.name)) current.push(station)
    lines.set(key, current)
  }
  for (const stations of lines.values()) {
    for (let originIndex = 0; originIndex < stations.length; originIndex += 1) {
      for (let destinationIndex = originIndex + 1; destinationIndex < Math.min(stations.length, originIndex + 4); destinationIndex += 1) {
        const origin = stations[originIndex]
        const destination = stations[destinationIndex]
        const match = findMlitRailRouteCandidates(network, origin.name, destination.name, "metro")
        if (match.status === "matched" && match.candidates.length === 1) return {
          origin: { name: origin.name, coordinate: origin.coordinates[0] },
          destination: { name: destination.name, coordinate: destination.coordinates[0] },
        }
      }
    }
  }
  throw new Error("The official Hokkaido network has no unique metro corridor fixture.")
}

async function setSyntheticMetroLeg(page: Page, stations: ReturnType<typeof uniqueMetroStationPair>, addAlternateScenario = false) {
  await page.evaluate(async ({ pair, addAlternate }) => {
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
    const places = trip.places as Array<Record<string, unknown>>
    Object.assign(places.find((place) => place.id === "pdx-a")!, { name: pair.origin.name, localName: pair.origin.name, coordinate: pair.origin.coordinate })
    Object.assign(places.find((place) => place.id === "pdx-b")!, { name: pair.destination.name, localName: pair.destination.name, coordinate: pair.destination.coordinate })
    const firstDay = (baseline.days as Array<Record<string, unknown>>)[0]
    const leg = (firstDay.legs as Array<Record<string, unknown>>)[0]
    const segment = (leg.segments as Array<Record<string, unknown>>)[0]
    leg.mode = "metro"
    leg.geometryQuality = "unknown"
    Object.assign(segment, {
      kind: "ride", mode: "metro", fromPlaceId: "pdx-a", toPlaceId: "pdx-b",
      departure: null, arrival: null, durationMinutes: null, durationStatus: "unknown", distanceKm: null,
      geometry: null, geometryQuality: "unknown", geometryDirection: "unknown", geometrySourceUrl: null,
      geometrySourceName: null, geometrySourceModel: null, geometrySourceRevision: null, geometryDistanceKm: null,
      geometryDurationMinutes: null, geometryEndpointSnapMeters: null,
      boardAt: pair.origin.name, exitAt: pair.destination.name,
      note: "Synthetic route matching fixture; not travel guidance.",
    })
    if (addAlternate) {
      const alternate = structuredClone(baseline)
      Object.assign(alternate, { id: "scenario:stale-route-request", name: "Stale request fixture", immutable: false })
      scenarios.push(alternate)
    }
    await new Promise<void>((resolveWrite, rejectWrite) => {
      const transaction = db.transaction("stores", "readwrite")
      transaction.objectStore("stores").put(store)
      transaction.oncomplete = () => resolveWrite()
      transaction.onerror = () => rejectWrite(transaction.error)
      transaction.onabort = () => rejectWrite(transaction.error)
    })
    db.close()
  }, { pair: stations, addAlternate: addAlternateScenario })
  await page.reload({ waitUntil: "domcontentloaded" })
}

function basemapRequestCount(page: Page) {
  return basemapRequestCounts.get(page)?.() ?? 0
}

async function fieldtripShellCacheName(page: Page) {
  const cacheName = await page.evaluate(async () => {
    const source = await fetch(`sw.js?cache-name=${Date.now()}`).then((response) => response.text())
    return source.match(/const CACHE = "(fieldtrip-shell-[a-f0-9]{16})"/)?.[1] ?? null
  })
  if (!cacheName) throw new Error("The built service worker does not have a build-specific cache name.")
  return cacheName
}

async function allowSyntheticOnlineBasemap(page: Page) {
  await page.unroute("https://tiles.openfreemap.org/**")
  await page.route("https://tiles.openfreemap.org/**", async (route) => {
    if (new URL(route.request().url()).pathname.startsWith("/styles/")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ version: 8, name: "Synthetic basemap fixture", sources: {}, layers: [{ id: "synthetic-background", type: "background", paint: { "background-color": "#e9e8e3" } }] }),
      })
      return
    }
    await route.abort()
  })
}

async function activate(page: Page, locator: Locator) {
  const browser = page.context().browser()?.browserType().name()
  const mobileSafari = await page.evaluate(() => /iPhone|iPad|iPod/i.test(navigator.userAgent))
  if (browser === "webkit" && !mobileSafari) {
    await locator.focus()
    await locator.press("Enter")
  } else if (mobileSafari) await locator.tap()
  else await locator.click()
}

async function toggleCheckbox(page: Page, locator: Locator, checked: boolean) {
  const isWebKit = page.context().browser()?.browserType().name() === "webkit"
  if (isWebKit) {
    if (await locator.isChecked() !== checked) {
      await locator.focus()
      await locator.press("Space")
    }
  } else if (checked) await locator.check()
  else await locator.uncheck()
}

async function setRangeValue(locator: Locator, value: number) {
  await locator.evaluate((element, nextValue) => {
    const input = element as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
    setter?.call(input, String(nextValue))
    input.dispatchEvent(new Event("input", { bubbles: true }))
    input.dispatchEvent(new Event("change", { bubbles: true }))
  }, value)
}

async function mockOpenMeteoInPage(page: Page, visitDate: string) {
  await page.evaluate((date) => {
    type WeatherTestWindow = Window & { __fieldtripWeatherRequests?: string[] }
    const testWindow = window as WeatherTestWindow
    testWindow.__fieldtripWeatherRequests = []
    const nativeFetch = window.fetch.bind(window)
    window.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input.toString())
      if (url.origin === "https://api.open-meteo.com") {
        testWindow.__fieldtripWeatherRequests?.push(url.href)
        return new Response(JSON.stringify({ daily: { time: [date], weather_code: [71], temperature_2m_max: [2], temperature_2m_min: [-5], precipitation_probability_max: [60], snowfall_sum: [3], wind_speed_10m_max: [20] } }), { status: 200, headers: { "Content-Type": "application/json" } })
      }
      return nativeFetch(input, init)
    }
  }, visitDate)
}

async function weatherRequestSummary(page: Page) {
  return page.evaluate(() => {
    type WeatherTestWindow = Window & { __fieldtripWeatherRequests?: string[] }
    const urls = (window as WeatherTestWindow).__fieldtripWeatherRequests ?? []
    const params = urls.length ? new URL(urls[urls.length - 1]).searchParams : null
    return {
      count: urls.length,
      keys: params ? [...params.keys()].sort() : [],
      locationAndForecastOnly: Boolean(params?.has("latitude") && params.has("longitude") && params.has("timezone") && !params.has("name") && !params.has("title") && !params.has("notes")),
    }
  })
}

async function privateStoreSnapshot(page: Page) {
  const json = await page.evaluate(async () => {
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
    return JSON.stringify(store)
  })
  const store = JSON.parse(json) as { trips: Array<Record<string, unknown>> }
  const summary = store.trips.map((trip) => {
    const scenarios = trip.scenarios as Array<{ id: string; immutable?: boolean; days: Array<{ activities: unknown[] }> }>
    const baseline = scenarios.find((scenario) => scenario.id === trip.baseScenarioId)
    const days = baseline?.days ?? []
    return {
      dayCount: days.length,
      activityCount: days.reduce((sum, day) => sum + day.activities.length, 0),
      placeCount: (trip.places as unknown[]).length,
      bookingCount: (trip.bookings as unknown[]).length,
      sourceBundleCount: (trip.sourceBundles as unknown[] | undefined)?.length ?? 0,
      baselineImmutable: baseline?.immutable === true,
    }
  }).sort((left, right) => left.activityCount - right.activityCount || left.placeCount - right.placeCount)
  return { json, hash: createHash("sha256").update(json).digest("hex"), summary }
}

function varint(value: number) {
  const bytes: number[] = []
  while (value > 127) { bytes.push((value & 127) | 128); value >>>= 7 }
  bytes.push(value)
  return bytes
}

function encodeValhallaPolyline6(points: [number, number][]) {
  let previousLatitude = 0
  let previousLongitude = 0
  let shape = ""
  const appendDelta = (delta: number) => {
    let value = delta < 0 ? -delta * 2 - 1 : delta * 2
    while (value >= 0x20) {
      shape += String.fromCharCode((0x20 | (value & 0x1f)) + 63)
      value = Math.floor(value / 32)
    }
    shape += String.fromCharCode(value + 63)
  }
  for (const [longitude, latitude] of points) {
    const scaledLatitude = Math.round(latitude * 1_000_000)
    const scaledLongitude = Math.round(longitude * 1_000_000)
    appendDelta(scaledLatitude - previousLatitude)
    appendDelta(scaledLongitude - previousLongitude)
    previousLatitude = scaledLatitude
    previousLongitude = scaledLongitude
  }
  return shape
}

function valhallaFixtureZip() {
  const packageRows: Record<string, unknown> = {
    "trip.json": { schema_version: "hokkaido-interchange-1.1", title: "Routing adapter fixture", timezone: "America/Los_Angeles", constraints: {} },
    "itinerary.json": { "2030-03-14": { date: "2030-03-14", activities: [
      { id: "synthetic-rail", mode: "jr", from_place: "station-a", to_place: "station-b", start: "10:05", duration_min: null, priority: "P1", timing_status: "unknown", title_ko: "Synthetic rail leg" },
    ] } },
    "places.json": [
      { id: "station-a", name_ko: "Synthetic origin", name_ja: "Synthetic origin", coordinate_status: "sourced_representative_point", coordinate: [0.001, 0.001] },
      { id: "station-b", name_ko: "Synthetic destination", name_ja: "Synthetic destination", coordinate_status: "sourced_representative_point", coordinate: [0.009, 0.008] },
    ],
    "routes.json": [],
    "transport.json": [{ id: "synthetic-operator-source", from_place: "station-a", to_place: "station-b", mode: "jr", board: "Unknown", exit: "Unknown", status: "unverified" }],
    "evidence.json": [],
    "activity_runbook.json": [],
    "family.json": { party: { adults: 2, infant_months: null }, policy: [] },
  }
  return zipSync(Object.fromEntries(Object.entries(packageRows).map(([name, value]) => [name, strToU8(JSON.stringify(value))])))
}

function routeReferenceFixtureZip() {
  return zipSync({
    "original.pdf": strToU8("%PDF-1.7\nSynthetic source document\n%%EOF"),
    "routes.json": strToU8(JSON.stringify([
      {
        id: "source-row-1",
        title: "Synthetic station connection",
        t: "Source time label",
        mode: "rail",
        travelmode: "transit",
        origin: "Synthetic origin",
        destination: "Synthetic destination",
        plan: "Check the operator timetable before travel.",
        budget: "Fare not verified",
        notes: "No schedule confirmation.",
        url: "https://www.google.com/maps/dir/?api=1&origin=Synthetic+origin&destination=Synthetic+destination&travelmode=transit",
        official: "https://transit.example/route",
        embed: "<iframe>not rendered</iframe>",
      },
      {
        id: "source-row-2",
        title: "Synthetic return option",
        t: "Second source time label",
        mode: "rail",
        travelmode: "transit",
        origin: "Synthetic destination",
        destination: "Synthetic origin",
        notes: "Second route is also unverified.",
      },
    ])),
  })
}

function gtfsFixtureZip(includeShape = true, routeType = 2) {
  const routeShortName = routeType === 3 ? "BUS" : "JR"
  const routeLongName = routeType === 3 ? "Fixture bus line" : "Fixture rail line"
  const tables: Record<string, string> = {
    "agency.txt": "agency_id,agency_name,agency_url,agency_timezone\na1,Transit fixture,https://transit.example,Asia/Tokyo\n",
    "stops.txt": ["stop_id,stop_name,stop_lat,stop_lon,platform_code", "origin,Fixture origin,0.001,0.001,1", "middle,Fixture mid-stop,0.004,0.004,2", "destination,Fixture destination,0.009,0.008,3"].join("\n"),
    "routes.txt": `route_id,route_short_name,route_long_name,route_type\nr1,${routeShortName},${routeLongName},${routeType}\n`,
    "trips.txt": "route_id,service_id,trip_id,trip_headsign,direction_id,shape_id\nr1,weekday,t1,Fixture destination,0,s1\n",
    "stop_times.txt": ["trip_id,arrival_time,departure_time,stop_id,stop_sequence", "t1,10:05:00,10:05:00,origin,1", "t1,10:15:00,10:16:00,middle,2", "t1,10:35:00,10:35:00,destination,3"].join("\n"),
    "shapes.txt": ["shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence", "s1,0.001,0.001,1", "s1,0.004,0.004,2", "s1,0.008,0.009,3"].join("\n"),
    "calendar.txt": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nweekday,1,1,1,1,1,0,0,20300301,20300331\n",
    "feed_info.txt": "feed_publisher_name,feed_publisher_url,feed_lang,feed_start_date,feed_end_date,feed_version\nTransit fixture,https://transit.example,ja,20300301,20300331,1.0\n",
    "licenses.txt": "license_id,license_url\nCC BY 4.0,https://creativecommons.org/licenses/by/4.0/\n",
  }
  if (!includeShape) {
    delete tables["shapes.txt"]
    tables["trips.txt"] = "route_id,service_id,trip_id,trip_headsign,direction_id\nr1,weekday,t1,Fixture destination,0\n"
  }
  return zipSync(Object.fromEntries(Object.entries(tables).map(([name, value]) => [name, strToU8(value)])))
}

function crc32(value: Buffer) {
  let crc = 0xffffffff
  for (const byte of value) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer) {
  const chunk = Buffer.alloc(12 + data.length)
  chunk.writeUInt32BE(data.length, 0)
  chunk.write(type, 4, "ascii")
  data.copy(chunk, 8)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length)
  return chunk
}

function syntheticRasterTile() {
  const width = 256
  const height = 256
  const scanlines = Buffer.alloc(height * (1 + width * 4))
  for (let y = 0; y < height; y += 1) scanlines[y * (1 + width * 4)] = 0
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 6
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(scanlines)),
    pngChunk("IEND", Buffer.alloc(0)),
  ])
}

function minimalRasterPack() {
  const image = syntheticRasterTile()
  const directory = Buffer.from([...varint(1), ...varint(0), ...varint(1), ...varint(image.byteLength), ...varint(1)])
  const metadata = Buffer.from(JSON.stringify({ name: "Synthetic PMTiles fixture", format: "png", bounds: [-180, -85.0511287, 180, 85.0511287] }))
  const rootOffset = 127
  const metadataOffset = rootOffset + directory.byteLength
  const tileDataOffset = metadataOffset + metadata.byteLength
  const result = Buffer.alloc(tileDataOffset + image.byteLength)
  result.write("PMTiles", 0, "ascii")
  result[7] = 3
  const header = new DataView(result.buffer, result.byteOffset, result.byteLength)
  const u64 = (offset: number, value: number) => header.setBigUint64(offset, BigInt(value), true)
  const i32 = (offset: number, value: number) => header.setInt32(offset, Math.round(value * 10_000_000), true)
  u64(8, rootOffset); u64(16, directory.byteLength); u64(24, metadataOffset); u64(32, metadata.byteLength)
  u64(40, 0); u64(48, 0); u64(56, tileDataOffset); u64(64, image.byteLength)
  u64(72, 1); u64(80, 1); u64(88, 1)
  result[96] = 1; result[97] = 1; result[98] = 1; result[99] = 2; result[100] = 0; result[101] = 0
  i32(102, -180); i32(106, -85.0511287); i32(110, 180); i32(114, 85.0511287)
  result[118] = 0; i32(119, 0); i32(123, 0)
  directory.copy(result, rootOffset); metadata.copy(result, metadataOffset); image.copy(result, tileDataOffset)
  return result
}

test.beforeEach(async ({ page }, testInfo) => {
  let basemapRequests = 0
  page.on("request", (request) => {
    if (request.url().startsWith("https://tiles.openfreemap.org/")) basemapRequests += 1
  })
  basemapRequestCounts.set(page, () => basemapRequests)
  await page.route("https://tiles.openfreemap.org/**", (route) => route.abort())
  await page.goto("/", { waitUntil: "domcontentloaded" })
  const isRouteSourcePreview = testInfo.title.includes("field-book route rows")
  if (isRouteSourcePreview) {
    await expect(page.getByRole("heading", { name: "New trip" })).toBeVisible()
    return
  }
  if (testInfo.title === "install metadata and platform icons are complete") return
  if (testInfo.title === "fresh install starts with a neutral empty trip") return
  await seedPortlandFamilyTrip(page)
  await expect(page.getByRole("heading", { name: "Portland family weekend · test fixture" })).toBeVisible()
  if ((page.viewportSize()?.width ?? 1440) <= 720) {
    await expect(page.locator(".app-shell")).toHaveAttribute("data-section", "map")
    await expect(page.locator(".app-shell")).toHaveAttribute("data-sheet", "compact")
    await activate(page, page.getByRole("button", { name: "Plan", exact: true }))
  }
})

test("install metadata and platform icons are complete", async ({ page }) => {
  const install = await page.evaluate(async () => {
    const manifest = await fetch("/manifest.webmanifest").then((response) => response.json()) as {
      display: string
      theme_color: string
      icons: Array<{ src: string; sizes: string; type: string; purpose: string }>
    }
    const icons = await Promise.all(manifest.icons.map(async (icon) => {
      const response = await fetch(icon.src)
      const bytes = new Uint8Array(await response.arrayBuffer())
      const png = icon.type === "image/png" && bytes.length > 24 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71
      const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      return {
        src: icon.src,
        purpose: icon.purpose,
        ok: response.ok,
        type: response.headers.get("content-type")?.split(";")[0],
        width: png ? header.getUint32(16) : null,
        height: png ? header.getUint32(20) : null,
      }
    }))
    const apple = await fetch("/fieldtrip-apple-touch.png")
    const appleBytes = new Uint8Array(await apple.arrayBuffer())
    const appleHeader = new DataView(appleBytes.buffer, appleBytes.byteOffset, appleBytes.byteLength)
    return { display: manifest.display, themeColor: manifest.theme_color, icons, apple: { ok: apple.ok, width: appleHeader.getUint32(16), height: appleHeader.getUint32(20) } }
  })
  expect(install.display).toBe("standalone")
  expect(install.themeColor).toBe("#fafaf8")
  expect(install.icons).toEqual(expect.arrayContaining([
    expect.objectContaining({ src: "./fieldtrip-192.png", purpose: "any", ok: true, type: "image/png", width: 192, height: 192 }),
    expect.objectContaining({ src: "./fieldtrip-512.png", purpose: "any", ok: true, type: "image/png", width: 512, height: 512 }),
    expect.objectContaining({ src: "./fieldtrip-maskable-512.png", purpose: "maskable", ok: true, type: "image/png", width: 512, height: 512 }),
  ]))
  expect(install.apple).toEqual({ ok: true, width: 180, height: 180 })
})

test("fresh install starts with a neutral empty trip", async ({ page }) => {
  await expect(page.getByRole("heading", { name: "New trip" })).toBeVisible()
  await expect(page.getByTestId("empty-itinerary")).toContainText("Add a first stop or import a plan you already have")
  await expect(page.locator(".plan-heading p")).toContainText("1 day · America/Chicago")
  await expect(page.locator(".scenario-select")).toHaveCount(0)
  await expect(page.locator(".date-chip.all-days")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Add first stop" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Import itinerary" })).toBeVisible()
  await expect(page.locator(".map-empty-note")).toHaveCount(0)
  await expect(page.locator(".time-scrubber")).toHaveCount(0)
  await expect(page.locator(".map-route-tray")).toHaveCount(0)
  await expect(page.locator(".activity-card")).toHaveCount(0)
  expect(basemapRequestCount(page)).toBe(0)
  const data = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<{ activeTripId: string; trips: Array<{ id: string; name: string; legacySource?: unknown; places: unknown[] }> }>((resolveStore, rejectStore) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result)
      request.onerror = () => rejectStore(request.error)
    })
    db.close()
    return store
  })
  expect(data.activeTripId).toBe("first-run-trip")
  expect(data.trips).toHaveLength(1)
  expect(data.trips[0]).toMatchObject({ id: "first-run-trip", name: "New trip", places: [] })
  expect(data.trips[0].legacySource).toBeUndefined()
})

test("a saved trip reopens map-first on mobile Safari", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-webkit", "Mobile startup contract.")
  await page.reload()
  await expect(page.locator(".app-shell")).toHaveAttribute("data-section", "map")
  await expect(page.locator(".app-shell")).toHaveAttribute("data-sheet", "compact")
  await expect(page.locator(".map-region")).toBeVisible()
  await expect(page.getByRole("button", { name: "Map", exact: true })).toHaveClass(/active/)
})

test("Markdown drafts import explicit addresses, route unknowns, and editable fixed events", async ({ page }) => {
  const markdown = `# Synthetic family plan\n\nDate/time local Asia/Tokyo.\n\n| Day | Window | Activity | Priority | Location | Address |\n| --- | --- | --- | --- | --- | --- |\n| 1 Mar 10 | 08:00–08:30 | Synthetic train to museum | P0 | Synthetic museum | 1 Synthetic Street, Sapporo |\n| 1 | 08:30–09:00 | Synthetic walk to entrance | P1 | | |\n| 2 Mar 11 | TBD | Synthetic family rest | P1 | | |`
  await page.locator('input[aria-label="Import data"]').setInputFiles({
    name: "synthetic-plan.md",
    mimeType: "text/markdown",
    buffer: Buffer.from(markdown),
  })
  await expect(page.getByRole("heading", { name: "Review itinerary draft" })).toBeVisible()
  await expect(page.locator(".modal-form")).toContainText("2 days · 3 activities")
  await page.getByLabel("Trip start date").fill("2027-03-10")
  await activate(page, page.getByRole("button", { name: "Import draft" }))
  await expect(page.getByRole("heading", { name: "Synthetic family plan" })).toBeVisible()
  await expect(page.locator(".date-chip:not(.all-days)")).toHaveCount(2)
  await expect(page.getByTestId("map-no-sourced-geometry")).toContainText("Names alone do not create pins")
  await expect(page.locator(".activity-card")).toHaveCount(2)
  await expect(page.locator(".activity-card").filter({ hasText: "Synthetic train" })).toContainText("Travel · Unknown")
  await activate(page, page.locator('[data-activity-id="md-activity-1"] .activity-main'))
  await expect(page.locator(".address-line")).toContainText("1 Synthetic Street, Sapporo")
  const fixed = page.getByTestId("fixed-event-editor")
  await expect(fixed.getByLabel("Why is this fixed?")).toHaveCount(0)
  await toggleCheckbox(page, fixed.getByRole("checkbox", { name: "Fixed event" }), true)
  await expect(fixed.getByLabel("Why is this fixed?")).toBeVisible()
  await fixed.getByLabel("Why is this fixed?").fill("Synthetic timed entry")
  await activate(page, fixed.getByRole("button", { name: "Save fixed event" }))
  await expect(fixed.getByRole("checkbox", { name: "Fixed event" })).toBeChecked()
  await expect(page.locator(".scenario-select option:checked")).toHaveText("Working plan")
  if ((page.viewportSize()?.width ?? 1440) <= 1020) await activate(page, page.locator(".inspector-head button"))
  await activate(page, page.locator(".date-chip:not(.all-days)").nth(1))
  await expect(page.locator(".activity-card")).toContainText("Synthetic family rest")
  expect(basemapRequestCount(page)).toBe(0)
})

test.describe("Markdown imported route reference", () => {
test.use({ serviceWorkers: "block" })

test("a route response attaches to its selected imported activity segment", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await allowSyntheticOnlineBasemap(page)
  const routeEndpoint = "http://127.0.0.1:4173/markdown-route-fixture"
  let requestCount = 0
  await page.context().route("**/markdown-route-fixture/route**", async (route) => {
    if (route.request().method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type" } })
      return
    }
    requestCount += 1
    const body = route.request().postDataJSON() as { locations: { lon: number; lat: number }[]; costing: string }
    expect(body.costing).toBe("pedestrian")
    expect(body.locations).toEqual([{ lon: -122.42, lat: 37.77 }, { lon: -122.41, lat: 37.78 }])
    const [from, to] = body.locations
    const midpoint: [number, number] = [(from.lon + to.lon) / 2, (from.lat + to.lat) / 2]
    const shape = encodeValhallaPolyline6([[from.lon, from.lat], midpoint, [to.lon, to.lat]])
    await route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ trip: { legs: [{ shape, summary: { time: 900, length: 0.8 } }] } }) })
  })

  const markdown = `# Synthetic route selection\n\nDate/time local Asia/Tokyo.\n\n## Day 1\n\n| Window | Mode | Activity | Priority |\n| --- | --- | --- | --- |\n| 09:00–09:15 | walk | Fixture origin → Fixture destination | P1 |`
  await page.locator('input[aria-label="Import data"]').setInputFiles({ name: "synthetic-route-selection.md", mimeType: "text/markdown", buffer: Buffer.from(markdown) })
  await expect(page.getByRole("heading", { name: "Review itinerary draft" })).toBeVisible()
  await page.getByLabel("Trip start date").fill("2030-03-14")
  await activate(page, page.getByRole("button", { name: "Import draft" }))
  await expect(page.getByRole("heading", { name: "Synthetic route selection" })).toBeVisible()

  await activate(page, page.getByRole("button", { name: "More", exact: true }))
  await page.getByLabel("Route provider endpoint URL").fill(routeEndpoint)
  await activate(page, page.getByRole("button", { name: "Save route provider" }))
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const root = await new Promise<Record<string, unknown>>((resolveRoot, rejectRoot) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveRoot(request.result as Record<string, unknown>)
      request.onerror = () => rejectRoot(request.error)
    })
    const trips = root.trips as Array<Record<string, unknown>>
    const trip = trips.find((item) => item.id === root.activeTripId)!
    const scenario = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.activeScenarioId)!
    const day = (scenario.days as Array<Record<string, unknown>>).find((item) => (item.activities as Array<Record<string, unknown>>).some((activity) => activity.id === "md-activity-1"))!
    const activity = (day.activities as Array<Record<string, unknown>>).find((item) => item.id === "md-activity-1")!
    const segment = (activity.segments as Array<Record<string, unknown>>)[0]
    const coordinates = new Map<unknown, [number, number]>([[segment.fromPlaceId, [-122.42, 37.77]], [segment.toPlaceId, [-122.41, 37.78]]])
    for (const place of trip.places as Array<Record<string, unknown>>) {
      if (!coordinates.has(place.id)) continue
      place.coordinate = coordinates.get(place.id)
      place.coordinateKind = "representative_point"
      const evidence = place.evidence as Array<Record<string, unknown>>
      evidence.push({ id: `e2e-coordinate:${String(place.id)}`, field: "coordinate", sourceUrl: null, sourceName: "Synthetic browser test fixture", observedAt: "2030-03-14T00:00:00.000Z", validUntil: null, status: "planned", note: "Test-only coordinates; not a real itinerary claim." })
    }
    const transaction = db.transaction("stores", "readwrite")
    transaction.objectStore("stores").put(root)
    await new Promise<void>((resolveCommit, rejectCommit) => {
      transaction.oncomplete = () => resolveCommit()
      transaction.onerror = () => rejectCommit(transaction.error)
      transaction.onabort = () => rejectCommit(transaction.error)
    })
    db.close()
  })
  await page.reload()
  await expect(page.getByRole("heading", { name: "Synthetic route selection" })).toBeVisible()
  await activate(page, page.locator(".mobile-nav button:nth-child(2)"))
  const activityCard = page.locator('.activity-card[data-activity-id="md-activity-1"]')
  await expect(activityCard).toBeVisible()
  await activate(page, activityCard.locator(".activity-main"))
  const inspector = page.getByRole("complementary", { name: "Selected" })
  const routeReference = inspector.locator(".segment-route-reference")
  await expect(routeReference).toBeVisible()
  await activate(page, routeReference.locator("summary"))
  await expect(routeReference.getByRole("button", { name: "Request route reference" })).toBeEnabled()
  await activate(page, routeReference.getByRole("button", { name: "Request route reference" }))
  await expect.poll(() => requestCount).toBe(1)
  await expect(inspector).toContainText("Valhalla route engine")

  const saved = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const root = await new Promise<Record<string, unknown>>((resolveRoot, rejectRoot) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveRoot(request.result as Record<string, unknown>)
      request.onerror = () => rejectRoot(request.error)
    })
    db.close()
    const trip = (root.trips as Array<Record<string, unknown>>).find((item) => item.id === root.activeTripId)!
    const scenarios = trip.scenarios as Array<Record<string, unknown>>
    const baseline = scenarios.find((item) => item.id === trip.baseScenarioId)!
    const active = scenarios.find((item) => item.id === trip.activeScenarioId)!
    const findActivity = (scenario: Record<string, unknown>) => (scenario.days as Array<{ activities: Array<Record<string, unknown>> }>).flatMap((day) => day.activities).find((item) => item.id === "md-activity-1")!
    const baselineActivity = findActivity(baseline)
    const activeActivity = findActivity(active)
    const originalSegment = (baselineActivity.segments as Array<Record<string, unknown>>)[0]
    const savedSegment = (activeActivity.segments as Array<Record<string, unknown>>).find((item) => item.id === "md-activity-1:source-mode")!
    return {
      baselineUnchanged: originalSegment.geometryQuality === "unknown" && originalSegment.geometry === null,
      branchCreated: baseline.id !== active.id && baseline.immutable === true,
      segmentIdentityPreserved: savedSegment.id === originalSegment.id,
      routeReference: savedSegment.geometryQuality === "reference" && Array.isArray(savedSegment.geometry) && savedSegment.geometry.length === 3,
      sourceLabelPreserved: savedSegment.sourceName === originalSegment.sourceName,
      scheduleStillUnknown: savedSegment.departure === null && savedSegment.arrival === null && savedSegment.durationMinutes === null && savedSegment.durationStatus === "unknown",
      modeledMetricsSeparate: savedSegment.geometryDurationMinutes === 15 && savedSegment.geometryDistanceKm === 0.8,
      geometrySource: savedSegment.geometrySourceName === "Valhalla route engine" && savedSegment.geometryDirection === "forward",
    }
  })
  expect(saved).toEqual({ baselineUnchanged: true, branchCreated: true, segmentIdentityPreserved: true, routeReference: true, sourceLabelPreserved: true, scheduleStillUnknown: true, modeledMetricsSeparate: true, geometrySource: true })
})
})

test("a synthetic route-reference package attaches without changing the trip", async ({ page }, testInfo) => {
  const readTripState = () => page.evaluate(async () => {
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
    return {
      id: trip.id,
      scenarios: JSON.stringify(trip.scenarios),
      places: JSON.stringify(trip.places),
      bookings: JSON.stringify(trip.bookings),
      sourceBundleCount: (trip.sourceBundles as unknown[] | undefined)?.length ?? 0,
      tripCount: (store.trips as unknown[]).length,
    }
  })

  const before = await readTripState()
  if ((page.viewportSize()?.width ?? 1440) < 600) await activate(page, page.locator(".mobile-nav button").nth(4))
  else await activate(page, page.getByRole("button", { name: /Trip tools and library|Trip library actions|여행 도구 및 보관함/ }))
  await activate(page, page.getByRole("button", { name: "Add source file" }))
  await page.locator('input[aria-label="Add a source file"]').setInputFiles({
    name: "routing-fixture.zip", mimeType: "application/zip", buffer: Buffer.from(valhallaFixtureZip()),
  })
  await expect(page.locator(".toast-message")).toContainText("Attached 8 source files")
  const attached = await readTripState()
  expect(attached.sourceBundleCount).toBe(1)
  await page.reload()
  await expect(page.locator(".trip-select-wrap select option:checked")).toHaveText("Portland family weekend · test fixture")
  if ((page.viewportSize()?.width ?? 1440) < 600) await activate(page, page.locator(".mobile-nav button").nth(4))
  else await activate(page, page.getByRole("button", { name: /Trip tools and library|Trip library actions|여행 도구 및 보관함/ }))
  await expect(page.locator(".source-library-heading")).toContainText("8 files")
  await page.locator(".source-search input").fill("Synthetic rail leg")
  const sourceFile = page.locator(".source-file-toggle").filter({ hasText: "itinerary.json" })
  await expect(sourceFile).toBeVisible()
  await expect(sourceFile).toContainText("routing-fixture.zip")
  await activate(page, sourceFile)
  await expect(page.locator(".source-file-content pre")).toContainText("Synthetic rail leg")
  const sourceAccessibility = await new AxeBuilder({ page }).include(".source-library").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
  expect(sourceAccessibility.violations.map((violation) => ({ id: violation.id, impact: violation.impact, targets: violation.nodes.map((node) => node.target) }))).toEqual([])
  if (testInfo.project.name === "chromium") await page.screenshot({ path: "evidence/screenshots/attached-reference-library-desktop.png", fullPage: false })
  if (testInfo.project.name === "mobile-webkit") await page.screenshot({ path: "evidence/screenshots/attached-reference-library-mobile.png", fullPage: false })
  const after = await readTripState()
  expect(after).toMatchObject({
    id: before.id,
    scenarios: before.scenarios,
    places: before.places,
    bookings: before.bookings,
    sourceBundleCount: 1,
    tripCount: before.tripCount,
  })
  expect(basemapRequestCount(page)).toBe(0)
  if (testInfo.project.name === "chromium") {
    await page.getByRole("button", { name: "Undo last change" }).click()
    await expect(page.locator(".toast-message")).toContainText("Last change undone")
    expect(await readTripState()).toMatchObject({ sourceBundleCount: 0, scenarios: before.scenarios, places: before.places, bookings: before.bookings })
  }
})

test("field-book route rows are readable source references and stay out of the plan", async ({ page }, testInfo) => {
  const before = await privateStoreSnapshot(page)
  if ((page.viewportSize()?.width ?? 1440) <= 720) await activate(page, page.locator(".mobile-nav button").nth(4))
  else await activate(page, page.getByRole("button", { name: /Trip tools and library|Trip library actions|여행 도구 및 보관함/ }))
  await activate(page, page.getByRole("button", { name: "Add source file" }))
  await page.locator('input[aria-label="Add a source file"]').setInputFiles({
    name: "synthetic-field-book.zip",
    mimeType: "application/zip",
    buffer: Buffer.from(routeReferenceFixtureZip()),
  })
  await expect(page.locator(".toast-message")).toContainText("Attached 2 source files on this device")

  const routeSource = page.locator(".source-file-toggle").filter({ hasText: "routes.json" })
  await expect(routeSource).toBeVisible()
  await expect(routeSource).toContainText("synthetic-field-book.zip")
  await activate(page, routeSource)
  const preview = page.getByTestId("route-source-preview")
  await expect(preview).toContainText("2 route references")
  await expect(preview).toContainText("not matched to a day or activity")
  await expect(preview).toContainText("No route geometry is included in these rows.")
  await expect(preview).toContainText("Source freshness is unknown.")
  await expect(preview.getByRole("heading", { name: "Synthetic station connection" })).toBeVisible()
  await expect(preview.locator(".route-source-list > li")).toHaveCount(2)
  const sourceSearch = page.locator(".source-search input")
  await sourceSearch.fill("return option")
  await expect(preview.locator(".route-source-list > li")).toHaveCount(1)
  await expect(preview.getByRole("heading", { name: "Synthetic return option" })).toBeVisible()
  await sourceSearch.fill("")
  await expect(preview.locator(".route-source-list > li")).toHaveCount(2)
  await expect(preview.getByRole("link", { name: "Open directions link" })).toHaveAttribute("href", /^https:\/\/www\.google\.com\/maps\/dir\//)
  await expect(preview.getByRole("link", { name: "Open source link" })).toHaveAttribute("href", "https://transit.example/route")
  await expect(preview.locator("iframe")).toHaveCount(0)

  const after = await privateStoreSnapshot(page)
  const itineraryFields = (snapshot: typeof before) => {
    const store = JSON.parse(snapshot.json) as { activeTripId: string; trips: Array<{ id: string; scenarios: unknown; places: unknown; bookings: unknown; costs: unknown }> }
    const trip = store.trips.find((item) => item.id === store.activeTripId)!
    return { scenarios: trip.scenarios, places: trip.places, bookings: trip.bookings, costs: trip.costs }
  }
  expect(itineraryFields(after)).toEqual(itineraryFields(before))

  const accessibility = await new AxeBuilder({ page }).include(".route-source-preview").analyze()
  expect(accessibility.violations).toEqual([])
  if (["chromium", "mobile-webkit"].includes(testInfo.project.name)) {
    await preview.evaluate((node) => node.scrollIntoView({ block: "start" }))
    await expect(page.locator(".toast-message")).toHaveCount(0)
    const screenshotPath = testInfo.project.name === "chromium"
      ? "evidence/screenshots/route-reference-source-desktop.png"
      : "evidence/screenshots/route-reference-source-mobile.png"
    await page.screenshot({ path: screenshotPath, fullPage: false })
  }
  await activate(page, preview.locator(".route-source-details summary").first())
  await expect(preview).toContainText("Check the operator timetable before travel.")
  await activate(page, preview.locator(".route-source-original summary"))
  await expect(preview.locator(".route-source-original pre")).toContainText("Synthetic origin")
})

test("supported synthetic trip ZIP imports and branches its conditional alternative", async ({ page }, testInfo) => {
  const packageRows: Record<string, unknown> = {
    "trip.json": { schema_version: "hokkaido-interchange-1.1", title: "Fixture trip", timezone: "America/Los_Angeles", constraints: {} },
    "itinerary.json": { "2030-03-14": { date: "2030-03-14", activities: [
      { id: "ride-1", mode: "jr", from_place: "station-a", to_place: "station-b", start: "10:05", end: "10:35", duration_min: 30, priority: "P0", timing_status: "planned_target", title_ko: "Sample train" },
      { id: "park-stop", mode: "stay", from_place: "station-b", to_place: "park", start: "10:00", duration_min: 45, priority: "P2", title_ko: "Park stop", sublegs: [
        { mode: "walk", from_place: "station-b", to_place: "park", duration_min: 5 },
        { mode: "wait", from_place: "station-b", to_place: "park", duration_min: null },
      ] },
      { id: "museum-stop", mode: "stay", to_place: "museum", start: "11:00", duration_min: 60, priority: "P1", title_ko: "Museum stop" },
    ] } },
    "places.json": [
      { id: "station-a", name_ko: "Station A", name_ja: "駅A", coordinate_status: "not_sourced", coordinate: [139, 36] },
      { id: "station-b", name_ko: "Station B", name_ja: "駅B", coordinate_status: "not_sourced", coordinate: [140, 37] },
      { id: "park", name_ko: "Park", name_ja: "公園", coordinate_status: "not_sourced" },
      { id: "museum", name_ko: "Museum", name_ja: "博物館", coordinate_status: "not_sourced" },
      { id: "candidate-place", name_ko: "Candidate place", name_ja: "Candidate place", coordinate_status: "sourced_representative_point", coordinate: [140.25, 37.25] },
    ],
    "routes.json": [{ id: "route-1", from: "station-a", to: "station-b", mode: "jr", geometry_status: "not_verified", geometry: [[139, 36], [140, 37]] }],
    "places.geojson": { type: "FeatureCollection", attribution: "Synthetic fixture only", features: [{ type: "Feature", geometry: { type: "Point", coordinates: [139, 36] }, properties: { status: "reference" } }] },
    "FIELD_BOOK.html": "<html><body><h1>Synthetic Field Book</h1><p>Family logistics notes</p><script>alert('must stay inert')</script></body></html>",
    "transport.json": [{ id: "transport-1", from_place: "station-a", to_place: "station-b", mode: "jr", board: "Platform unknown", exit: "Exit unknown", departures: ["08:15", "09:15"], arrivals: ["08:45"], boarding_cutoff_min: 12, status: "prior timetable" }],
    "evidence.json": [{ id: "source-1", scope: "fixture schedule", url: "https://example.com/", status: "reference" }],
    "activity_runbook.json": [
      { activity_id: "ride-1", action: "Synthetic transfer action." },
      { activity_id: "park-stop", action: "Synthetic arrival note.", decision: "Synthetic keep decision.", place_guide_id: "park", source_ids: ["source-1"] },
    ],
    "place_guides.json": [{ place_id: "park", onsite: "Synthetic family facility note.", decision: "Synthetic field-guide decision.", status: "fixture source label", source_ids: ["source-1"] }],
    "family.json": { party: { adults: 2, infant_months: 12 }, policy: [] },
    "reservations.json": [{ id: "hotel-fixture", pre_request_candidate: "Fixture hotel", status: "not_booked", pre_request_note: "Ask for a crib.", required: "Email the property.", date: "2030-03-15", time: "09:30", price: "1000 JPY", deadline: "2029-12-01", target_sales_open: "2029-11-01", quote_ids: ["hotel-q1"], url: "https://book.example/stay", alternative_url: "https://alt.example/stay" }],
    "alternatives.json": [{ id: "rain-plan", day: "2030-03-14", trigger: "Heavy rain", action: "Choose indoor activities", preserve: ["Museum stop"] }],
  }
  const zipped = zipSync(Object.fromEntries(Object.entries(packageRows).map(([name, value]) => [name, strToU8(JSON.stringify(value))])))
  if ((page.viewportSize()?.width ?? 1440) < 600) await activate(page, page.locator(".mobile-nav button").nth(4))
  else await activate(page, page.getByRole("button", { name: /Trip tools and library|Trip library actions|여행 도구 및 보관함/ }))
  await page.locator('input[aria-label="Import data"]').setInputFiles({ name: "fixture-trip.zip", mimeType: "application/zip", buffer: Buffer.from(zipped) })
  await expect(page.locator(".plan-heading h1")).toHaveText("Fixture trip")
  if (testInfo.project.name === "chromium") {
    const readiness = page.locator(".readiness-panel")
    await activate(page, readiness.locator("summary"))
    await expect(readiness.locator("> ul > li").first()).toBeVisible()
    await expect(page.locator(".map-status")).toBeVisible()
    await expect(page.locator(".toast-message")).toHaveCount(0)
    await page.screenshot({ path: "evidence/screenshots/readiness-issues.png", fullPage: false })
    await activate(page, readiness.locator("summary"))
  }
  await expect(page.getByText("駅B", { exact: true })).toBeVisible()
  await expect(page.getByTestId("map-route-geometry-status")).toContainText(/0\/\d+ path segments|경로 구간 0\/\d+/)
  await activate(page, page.locator('.activity-card[data-activity-id="ride-1"] .activity-main'))
  const rideInspector = page.locator(".inspector")
  await expect(rideInspector.locator(".transport-reference")).toContainText("stale")
  await activate(page, rideInspector.locator(".transport-reference summary"))
  await expect(rideInspector.locator(".transport-schedule-options")).toContainText("08:15")
  await expect(rideInspector.locator(".transport-reference")).toContainText("실시간 아님")
  await expect(rideInspector).toContainText("12 min")
  await activate(page, rideInspector.locator(".inspector-head button"))
  await activate(page, page.locator('.activity-card[data-activity-id="park-stop"] .activity-main'))
  const stopInspector = page.locator(".inspector")
  await expect(stopInspector.locator(".transport-subsegments")).toContainText("도보 · 도보")
  await expect(stopInspector.locator(".transport-subsegments")).toContainText("미확인 · 대기")
  await expect(stopInspector.locator(".transport-subsegments")).toContainText("소요 시간 미확인")
  await expect(stopInspector.locator(".operational-guidance")).toContainText("Synthetic family facility note.")
  await expect(stopInspector.locator(".operational-guidance")).toContainText("Synthetic arrival note.")
  await expect(stopInspector.locator(".operational-guidance")).toContainText("Synthetic field-guide decision.")
  await expect(stopInspector.locator(".evidence-item a")).toHaveAttribute("href", "https://example.com/")
  await activate(page, stopInspector.getByText("가족 접근 정보 및 출처 편집", { exact: true }))
  const accessEditor = stopInspector.locator(".family-access-form")
  await accessEditor.locator('[name="accessField"]').selectOption("stroller")
  await accessEditor.locator('[name="accessValue"]').fill("Synthetic stroller entry note.")
  await accessEditor.locator('[name="accessStatus"]').selectOption("verified")
  await activate(page, accessEditor.getByRole("button", { name: "접근 정보 저장" }))
  await expect(accessEditor.getByRole("alert")).toContainText("확인된 접근 정보에는 내용, HTTPS 출처, 확인 날짜가 필요합니다.")
  await accessEditor.locator('[name="accessSourceUrl"]').fill("https://example.com/synthetic-stroller-access")
  await accessEditor.locator('[name="accessCheckedOn"]').fill("2029-01-01")
  await accessEditor.locator('[name="accessValidUntil"]').fill("2030-04-01")
  await activate(page, accessEditor.getByRole("button", { name: "접근 정보 저장" }))
  await expect(stopInspector.locator(".access-grid > div").first()).toContainText("Synthetic stroller entry note.")
  await expect(stopInspector.locator(".access-grid > div").first().locator(".evidence-pill")).toHaveText("verified")
  await expect(stopInspector.locator(".evidence-item").filter({ hasText: "유모차" }).locator("a")).toHaveAttribute("href", "https://example.com/synthetic-stroller-access")
  await activate(page, stopInspector.getByText("가족 접근 정보 및 출처 편집", { exact: true }))
  const familyAccessA11y = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
  expect(familyAccessA11y.violations.map((violation) => ({ id: violation.id, impact: violation.impact, targets: violation.nodes.map((node) => node.target) }))).toEqual([])
  if (testInfo.project.name === "chromium") {
    await expect(page.locator(".toast-message")).toHaveCount(0)
    await page.screenshot({ path: "evidence/screenshots/family-access-evidence.png", fullPage: false })
  }
  await accessEditor.locator('[name="accessValidUntil"]').fill("2029-11-01")
  await activate(page, accessEditor.getByRole("button", { name: "접근 정보 저장" }))
  await expect(stopInspector.locator(".access-grid > div").first().locator(".evidence-pill")).toHaveText("stale")
  await activate(page, stopInspector.getByText("가족 접근 정보 및 출처 편집", { exact: true }))
  await accessEditor.locator('[name="accessValidUntil"]').fill("2030-05-01")
  await activate(page, accessEditor.getByRole("button", { name: "접근 정보 저장" }))
  await expect(stopInspector.locator(".access-grid > div").first().locator(".evidence-pill")).toHaveText("verified")
  if (testInfo.project.name === "chromium") {
    await expect(page.locator(".toast-message")).toHaveCount(0)
    await stopInspector.locator(".operational-guidance").scrollIntoViewIfNeeded()
    await page.screenshot({ path: "evidence/screenshots/imported-field-guidance.png", fullPage: false })
    await page.screenshot({ path: "evidence/screenshots/transport-breakdown.png", fullPage: false })
  }
  await activate(page, stopInspector.locator(".inspector-head button"))
  if ((page.viewportSize()?.width ?? 1440) < 600) await activate(page, page.locator(".mobile-nav button").nth(4))
  else await activate(page, page.getByRole("button", { name: /Trip tools and library|Trip library actions|여행 도구 및 보관함/ }))
  const conditionalAlternatives = page.locator(".package-section").filter({ hasText: "조건별 대안" })
  await activate(page, conditionalAlternatives.locator("summary"))
  await activate(page, page.getByRole("button", { name: "시나리오로 탐색" }))
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("Museum stop")
  await expect(dialog).toContainText("公園")
  await expect(dialog.locator(".alternative-stop input").first()).toBeDisabled()
  await toggleCheckbox(page, dialog.locator(".alternative-stop").filter({ hasText: "公園" }).locator("input"), true)
  await activate(page, dialog.getByRole("button", { name: "대안 분기 만들기" }))
  await expect(page.locator(".app-shell")).toHaveAttribute("data-section", "plan")
  await expect(page.locator(".scenario-select option").nth(1)).toHaveText("If: Heavy rain")
  await expect(page.locator('.activity-card[data-activity-id="park-stop"]')).toHaveAttribute("data-status", "skipped")
  await expect(page.locator(".scenario-context")).toContainText("Museum stop")
  if ((page.viewportSize()?.width ?? 1440) < 600) await activate(page, page.locator(".mobile-nav button").nth(2))
  else await activate(page, page.locator(".desktop-today"))
  await expect(page.locator(".app-shell")).toHaveAttribute("data-section", "today")
  const routeCheck = page.locator(".today-route-check").filter({ hasText: /출발 전 경로 확인|Check before departure/ })
  await expect(routeCheck).toBeVisible()
  await expect(routeCheck).toContainText("미확인")
  if (testInfo.project.name === "chromium") {
    await expect(page.locator(".toast-message")).toHaveCount(0)
    await page.screenshot({ path: "evidence/screenshots/today-return-check.png", fullPage: false })
  }
  await activate(page, page.locator(".brand"))
  if (testInfo.project.name === "chromium") {
    await expect(page.locator(".toast-message")).toHaveCount(0)
    await page.screenshot({ path: "evidence/screenshots/conditional-alternative-flow.png", fullPage: false })
  }
  await page.locator(".scenario-select").selectOption({ index: 0 })
  await expect(page.locator('.activity-card[data-activity-id="park-stop"]')).toHaveAttribute("data-status", "planned")
  if ((page.viewportSize()?.width ?? 1440) < 600) await activate(page, page.locator(".mobile-nav button").nth(4))
  else await activate(page, page.getByRole("button", { name: /Trip tools and library|Trip library actions|여행 도구 및 보관함/ }))
  const sourceLibrary = page.locator(".source-library")
  await expect(sourceLibrary).toBeVisible()
  const sourceSearch = sourceLibrary.getByRole("searchbox", { name: /search source material|원본 자료 검색/i })
  await sourceSearch.fill("FeatureCollection")
  await expect(sourceLibrary.locator(".source-file")).toHaveCount(1)
  await activate(page, sourceLibrary.getByRole("button", { name: /places\.geojson/i }))
  await expect(sourceLibrary.locator(".source-file-content pre")).toContainText("FeatureCollection")
  await sourceSearch.fill("FIELD_BOOK.html")
  await expect(sourceLibrary.locator(".source-file")).toHaveCount(1)
  await activate(page, sourceLibrary.getByRole("button", { name: /FIELD_BOOK\.html/i }))
  await expect(sourceLibrary.locator(".source-file-content pre")).toContainText("Synthetic Field Book")
  await expect(sourceLibrary.locator(".source-file-content pre")).not.toContainText("must stay inert")
  await expect(page.locator(".toast-message")).toHaveCount(0)
  await sourceLibrary.evaluate((element) => element.scrollIntoView({ block: "start", behavior: "instant" }))
  if (testInfo.project.name === "chromium") {
    const sourceLibraryA11y = await new AxeBuilder({ page }).include(".source-library").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
    expect(sourceLibraryA11y.violations.map((violation) => ({ id: violation.id, impact: violation.impact, targets: violation.nodes.map((node) => node.target) }))).toEqual([])
    await page.screenshot({ path: "evidence/screenshots/imported-source-library.png", fullPage: false })
  }
  if (testInfo.project.name === "mobile-webkit") await page.screenshot({ path: "evidence/screenshots/imported-source-library-mobile.png", fullPage: false })
  await page.setViewportSize({ width: 390, height: 844 })
  await activate(page, page.locator(".mobile-nav button").nth(3))
  const booking = page.locator(".booking-item").first()
  await expect(booking).toContainText("Fixture hotel")
  await activate(page, booking.locator("summary"))
  const bookingDetails = booking.locator(".booking-detail-content")
  await expect(bookingDetails).toContainText("Ask for a crib.")
  await expect(bookingDetails).toContainText("Email the property.")
  await expect(bookingDetails).toContainText("Target sales open: 2029-11-01.")
  await expect(bookingDetails).toContainText("Quote references: hotel-q1.")
  await expect(bookingDetails.getByRole("link", { name: /Open booking source|예약 출처 열기/i })).toHaveAttribute("href", "https://book.example/stay")
  await expect(bookingDetails.getByRole("link", { name: /Open alternative source|대체 출처 열기/i })).toHaveAttribute("href", "https://alt.example/stay")
  if (testInfo.project.name === "chromium") {
    const bookingA11y = await new AxeBuilder({ page }).include(".booking-panel").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
    expect(bookingA11y.violations.map((violation) => ({ id: violation.id, impact: violation.impact, targets: violation.nodes.map((node) => node.target) }))).toEqual([])
    await page.screenshot({ path: "evidence/screenshots/imported-booking-detail.png", fullPage: false })
  }

  await activate(page, page.locator(".mobile-nav button").nth(0))
  const replaceCard = page.locator('.activity-card[data-activity-id="park-stop"]')
  await activate(page, replaceCard.getByRole("button", { name: "대체", exact: true }))
  const replaceDialog = page.getByRole("dialog")
  await replaceDialog.locator('[name="placeId"]').selectOption("candidate-place")
  await expect(replaceDialog.locator('[name="title"]')).toHaveValue("Candidate place")
  await activate(page, replaceDialog.getByRole("button", { name: "활동 대체", exact: true }))
  await expect(replaceCard).toContainText("Candidate place")
  await expect(page.locator('.map-place-hit[aria-label*="Candidate place"]')).toBeVisible()
  const selectedReplacement = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const state = await new Promise<{ activeTripId: string; trips: Array<Record<string, unknown>> }>((resolveState, rejectState) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveState(request.result as { activeTripId: string; trips: Array<Record<string, unknown>> })
      request.onerror = () => rejectState(request.error)
    })
    db.close()
    const trip = state.trips.find((item) => item.id === state.activeTripId)!
    const baseline = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.baseScenarioId)!
    const active = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.activeScenarioId)!
    const day = (active.days as Array<Record<string, unknown>>).find((item) => item.id === "day:2030-03-14")!
    const baselineDay = (baseline.days as Array<Record<string, unknown>>).find((item) => item.id === "day:2030-03-14")!
    const activity = (day.activities as Array<Record<string, unknown>>).find((item) => item.id === "park-stop")!
    const baselineActivity = (baselineDay.activities as Array<Record<string, unknown>>).find((item) => item.id === "park-stop")!
    const adjacent = (day.legs as Array<Record<string, unknown>>).filter((leg) => leg.fromActivityId === "park-stop" || leg.toActivityId === "park-stop")
    return { placeId: activity.placeId, baselinePlaceId: baselineActivity.placeId, activeIsBaseline: active.id === baseline.id, segmentsCleared: (activity.segments as unknown[]).length === 0, transportCleared: activity.transport === undefined, adjacent: adjacent.map((leg) => ({ reconnectRequired: leg.reconnectRequired, segments: (leg.segments as Array<Record<string, unknown>>).map((segment) => ({ geometry: segment.geometry, durationMinutes: segment.durationMinutes, durationStatus: segment.durationStatus })) })) }
  })
  expect(selectedReplacement.placeId).toBe("candidate-place")
  expect(selectedReplacement).toMatchObject({ baselinePlaceId: "park", activeIsBaseline: false })
  expect(selectedReplacement.segmentsCleared).toBe(true)
  expect(selectedReplacement.transportCleared).toBe(true)
  expect(selectedReplacement.adjacent.length).toBeGreaterThan(0)
  expect(selectedReplacement.adjacent.every((leg) => leg.reconnectRequired && leg.segments.every((segment) => segment.geometry === null && segment.durationMinutes === null && segment.durationStatus === "unknown"))).toBe(true)
})

test.describe("Valhalla route reference provider flow", () => {
test.use({ serviceWorkers: "block" })

test("unique official metro corridors attach with one deliberate action and preserve unknowns", async ({ page }, testInfo) => {
  const pair = uniqueMetroStationPair()
  await setSyntheticMetroLeg(page, pair)
  const toggle = page.locator(".mlit-day-review-toggle")
  await toggle.scrollIntoViewIfNeeded()
  await activate(page, toggle)
  const matches = page.locator(".mlit-day-review-row")
  await expect(matches).toHaveCount(1)
  await expect(matches.first()).toContainText("Reference added")
  await expect(page.locator(".mlit-day-review-batch button")).toContainText("1 corridor added")
  const railA11y = await new AxeBuilder({ page }).include(".mlit-day-review").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
  expect(railA11y.violations.map((violation) => ({ id: violation.id, impact: violation.impact, targets: violation.nodes.map((node) => node.target) }))).toEqual([])
  if (testInfo.project.name === "chromium") await page.screenshot({ path: "evidence/screenshots/mlit-unique-corridor-desktop.png", fullPage: false })
  if (testInfo.project.name === "mobile-webkit") await page.screenshot({ path: "evidence/screenshots/mlit-unique-corridor-mobile.png", fullPage: false })

  const stored = await page.evaluate(async () => {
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
    const working = scenarios.find((item) => item.id === trip.activeScenarioId)!
    const baselineSegment = ((((baseline.days as Array<Record<string, unknown>>)[0].legs as Array<Record<string, unknown>>)[0].segments as Array<Record<string, unknown>>)[0])
    const workingSegment = ((((working.days as Array<Record<string, unknown>>)[0].legs as Array<Record<string, unknown>>)[0].segments as Array<Record<string, unknown>>)[0])
    const edits = working.edits as Array<Record<string, unknown>>
    const latestEdit = edits.at(-1)!
    return {
      baselineImmutable: baseline.immutable === true && baseline.id !== working.id,
      baselineUnchanged: baselineSegment.geometryQuality === "unknown" && baselineSegment.geometry === null,
      geometryQuality: workingSegment.geometryQuality,
      geometryDirection: workingSegment.geometryDirection,
      geometrySource: workingSegment.geometrySourceName,
      geometrySourceUrl: workingSegment.geometrySourceUrl,
      geometryRevision: workingSegment.geometrySourceRevision,
      boardAndExitPreserved: workingSegment.boardAt !== null && workingSegment.exitAt !== null,
      scheduleAndModeledTimeUnknown: workingSegment.departure === null && workingSegment.arrival === null && workingSegment.durationMinutes === null && workingSegment.geometryDurationMinutes === null,
      geometryPoints: Array.isArray(workingSegment.geometry) ? workingSegment.geometry.length : 0,
      editDirection: (latestEdit.after as Record<string, unknown>).geometryDirection,
    }
  })
  expect(stored).toMatchObject({
    baselineImmutable: true,
    baselineUnchanged: true,
    geometryQuality: "reference",
    geometryDirection: "forward",
    geometrySource: expect.stringContaining("MLIT N02-25"),
    geometrySourceUrl: "https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-2025.html",
    geometryRevision: expect.any(String),
    boardAndExitPreserved: true,
    scheduleAndModeledTimeUnknown: true,
    editDirection: "forward",
  })
  expect(stored.geometryPoints).toBeGreaterThan(2)
})

test("an opened rail match is discarded when the active scenario changes", async ({ page }) => {
  await setSyntheticMetroLeg(page, uniqueMetroStationPair(), true)
  let releaseDataset!: () => void
  let reportRequest!: () => void
  const datasetReleased = new Promise<void>((resolve) => { releaseDataset = resolve })
  const datasetRequested = new Promise<void>((resolve) => { reportRequest = resolve })
  await page.route("**/data/mlit-hokkaido-rail.json", async (route) => {
    reportRequest()
    await datasetReleased
    await route.continue()
  })
  const toggle = page.locator(".mlit-day-review-toggle")
  await toggle.scrollIntoViewIfNeeded()
  await activate(page, toggle)
  await datasetRequested
  await page.locator(".scenario-select").selectOption("scenario:stale-route-request")
  await expect(page.locator(".scenario-select option:checked")).toHaveText("Stale request fixture")
  releaseDataset()
  await expect(toggle).toContainText("1 rail or subway connection")
  await expect(toggle).not.toContainText("Matching on this device")
  await expect(page.locator(".mlit-day-review-row")).toHaveCount(0)
  const snapshot = await page.evaluate(async () => {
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
    const segment = ((((scenario.days as Array<Record<string, unknown>>)[0].legs as Array<Record<string, unknown>>)[0].segments as Array<Record<string, unknown>>)[0])
    return { scenarioId: scenario.id, geometry: segment.geometry, geometryQuality: segment.geometryQuality }
  })
  expect(snapshot).toEqual({ scenarioId: "scenario:stale-route-request", geometry: null, geometryQuality: "unknown" })
})

test("route references are explicit, sourced, and separate from schedule facts", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await allowSyntheticOnlineBasemap(page)
  const routeEndpoint = "http://127.0.0.1:4173/routing-fixture"
  let requestCount = 0
  let routeResponded = false
  let requestedLocations: { lon: number; lat: number }[] = []
  await page.context().route("**/routing-fixture/route**", async (route) => {
    if (route.request().method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "POST, OPTIONS", "access-control-allow-headers": "content-type" } })
      return
    }
    requestCount += 1
    const body = route.request().postDataJSON() as { locations: { lon: number; lat: number }[]; costing: string }
    requestedLocations = body.locations
    expect(body.costing).toBe("multimodal")
    const [from, to] = body.locations
    const midpoint: [number, number] = [(from.lon + to.lon) / 2, (from.lat + to.lat) / 2]
    const shape = encodeValhallaPolyline6([[from.lon, from.lat], midpoint, [to.lon, to.lat]])
    await route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ trip: { legs: [{ shape, summary: { time: 1_800, length: 3.4 } }] } }) })
    routeResponded = true
  })

  await activate(page, page.getByRole("button", { name: "More", exact: true }))
  await page.getByLabel("Route provider endpoint URL").fill(routeEndpoint)
  await activate(page, page.getByRole("button", { name: "Save route provider" }))
  expect(requestCount).toBe(0)
  const syntheticZip = valhallaFixtureZip()
  await page.locator('input[aria-label="Import data"]').setInputFiles({ name: "routing-fixture.zip", mimeType: "application/zip", buffer: Buffer.from(syntheticZip) })
  await expect(page.getByRole("heading", { name: "Routing adapter fixture" })).toBeVisible()
  const languageButton = page.locator(".language-button")
  if ((await languageButton.innerText()).trim() === "EN") {
    await activate(page, languageButton)
    await expect(page.locator("html")).toHaveAttribute("lang", "en")
    await expect(languageButton).toContainText("KO")
  }
  await activate(page, page.locator(".mobile-nav button:nth-child(2)"))
  await activate(page, page.locator(".date-chip:not(.all-days)").first())
  const activity = page.locator('.activity-card[data-activity-id="synthetic-rail"]')
  await expect(activity).toBeVisible()
  await activate(page, activity.locator(".activity-main"))
  const inspector = page.getByRole("complementary", { name: "Selected" })
  await expect(inspector.getByRole("region", { name: "Route reference request" })).toBeVisible()
  await expect(inspector.getByLabel("Routing model")).toHaveValue("multimodal")
  expect(requestCount).toBe(0)
  await activate(page, inspector.getByRole("button", { name: "Request route reference" }))
  await expect.poll(() => requestCount).toBe(1)
  await expect.poll(() => routeResponded).toBe(true)
  await expect(inspector).toContainText("Valhalla route engine")
  const transportEvidence = inspector.locator(".transport-reference")
  await expect(transportEvidence).toContainText("Route shape and duration are estimates from the selected routing model.")
  if (testInfo.project.name === "chromium") {
    await transportEvidence.scrollIntoViewIfNeeded()
    await expect(transportEvidence).toBeInViewport()
    await expect(page.locator(".toast-message")).toHaveCount(0)
    await page.screenshot({ path: "evidence/screenshots/valhalla-route-evidence-mobile.png", fullPage: false })
  }
  expect(requestCount).toBe(1)
  expect(requestedLocations).toEqual([{ lon: 0.001, lat: 0.001 }, { lon: 0.009, lat: 0.008 }])

  const savedRoute = await page.evaluate(async (expectedEndpoint) => {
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
    const active = scenarios.find((item) => item.id === trip.activeScenarioId)!
    const original = (baseline.days as Array<{ activities: Array<Record<string, unknown>> }>).flatMap((day) => day.activities).find((item) => item.id === "synthetic-rail")!
    const current = (active.days as Array<{ activities: Array<Record<string, unknown>> }>).flatMap((day) => day.activities).find((item) => item.id === "synthetic-rail")!
    const route = (current.segments as Array<Record<string, unknown>>).find((item) => item.id === "valhalla-route:synthetic-rail")!
    const before = original.transport as Record<string, unknown>
    const after = current.transport as Record<string, unknown>
    return {
      baselineQuality: before.geometryQuality,
      activeQuality: after.geometryQuality,
      routeQuality: route.geometryQuality,
      durationStatus: route.durationStatus,
      durationMinutes: route.durationMinutes,
      timeFieldsRemainUnknown: route.departure === null && route.arrival === null && route.boardAt === null && route.exitAt === null,
      operatorFactsPreserved: after.boardAt === "Unknown" && after.exitAt === "Unknown" && after.serviceStatus === "unverified" && after.sourceName === before.sourceName,
      activityScheduleUnchanged: current.targetStart === original.targetStart && current.targetEnd === original.targetEnd && current.durationMinutes === original.durationMinutes,
      geometryPoints: (route.geometry as unknown[]).length,
      sourcePresent: route.sourceName === "Valhalla route engine" && route.sourceUrl === expectedEndpoint,
      workingBranch: active.id !== baseline.id,
    }
  }, `${routeEndpoint}/route`)
  expect(savedRoute).toEqual({ baselineQuality: "unknown", activeQuality: "reference", routeQuality: "reference", durationStatus: "estimate", durationMinutes: 30, timeFieldsRemainUnknown: true, operatorFactsPreserved: true, activityScheduleUnchanged: true, geometryPoints: 3, sourcePresent: true, workingBranch: true })
  await activate(page, page.locator(".mobile-nav button").nth(0))
  if (await page.locator(".inspector").isVisible()) {
    await activate(page, page.locator(".inspector-head .icon-button"))
  }
  const showJourneyDetails = page.getByTestId("map-route-details-toggle")
  if (await showJourneyDetails.isVisible() && await showJourneyDetails.getAttribute("aria-expanded") !== "true") await activate(page, showJourneyDetails)
  await expect(showJourneyDetails).toHaveAttribute("aria-expanded", "true")
  const activeRouteRow = page.locator(".route-tray-row.active")
  await expect(activeRouteRow).toBeVisible()
  await expect(activeRouteRow).toContainText(/route reference/i)
  await expect.poll(async () => page.evaluate(() => {
    const overlays = Array.from(document.querySelectorAll<HTMLElement>(".map-route-tray, .map-focus-button"))
      .filter((overlay) => getComputedStyle(overlay).display !== "none" && getComputedStyle(overlay).visibility !== "hidden")
      .map((overlay) => overlay.getBoundingClientRect())
    return Array.from(document.querySelectorAll<HTMLButtonElement>(".map-place-hit")).flatMap((marker) => {
      const bounds = marker.getBoundingClientRect()
      return overlays.some((overlay) => bounds.left < overlay.right && bounds.right > overlay.left && bounds.top < overlay.bottom && bounds.bottom > overlay.top)
        ? [marker.dataset.placeId]
        : []
    })
  })).toEqual([])
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false)
  const accessibility = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
  expect(accessibility.violations.map((violation) => violation.id), JSON.stringify(accessibility.violations, null, 2)).toEqual([])
  if (testInfo.project.name === "chromium") {
    await expect(page.locator(".toast-message")).toHaveCount(0)
    await page.screenshot({ path: "evidence/screenshots/valhalla-route-reference.png", fullPage: false })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload()
    await expect(page.getByRole("heading", { name: "Routing adapter fixture" })).toBeVisible()
    await activate(page, page.locator(".mobile-nav button").nth(0))
    await page.setViewportSize({ width: 1440, height: 900 })
    await activate(page, page.getByRole("button", { name: "Load online map" }))
    await expect(page.locator(".map-route-tray")).toContainText(/route reference/i)
    await expect(page.locator(".map-status")).toContainText("OpenFreeMap · route references")
    await page.screenshot({ path: "evidence/screenshots/valhalla-route-map-desktop.png", fullPage: false })
  }
})

test("local GTFS shapes stay on device and attach a dated schedule reference to a scenario", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const externalRequests: string[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.hostname === "transit.example" || url.hostname === "creativecommons.org") externalRequests.push(url.href)
  })
  await page.locator('input[aria-label="Import data"]').setInputFiles({ name: "routing-fixture.zip", mimeType: "application/zip", buffer: Buffer.from(valhallaFixtureZip()) })
  await expect(page.getByRole("heading", { name: "Routing adapter fixture" })).toBeVisible()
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
    const activity = (scenario.days as Array<{ activities: Array<Record<string, unknown>> }>).flatMap((day) => day.activities).find((item) => item.id === "synthetic-rail")!
    const transport = activity.transport as Record<string, unknown>
    transport.boardAt = "Fixture origin Station · platform not confirmed for the trip date"
    transport.exitAt = "Fixture destination Station · platform 3"
    const transaction = db.transaction("stores", "readwrite")
    transaction.objectStore("stores").put({ ...store, id: "root" })
    await new Promise<void>((resolveWrite, rejectWrite) => {
      transaction.oncomplete = () => resolveWrite()
      transaction.onerror = () => rejectWrite(transaction.error)
      transaction.onabort = () => rejectWrite(transaction.error)
    })
    db.close()
  })
  await page.reload()
  await expect(page.getByRole("heading", { name: "Routing adapter fixture" })).toBeVisible()
  const languageButton = page.locator(".language-button")
  if ((await languageButton.innerText()).trim() === "EN") await activate(page, languageButton)
  await activate(page, page.locator(".mobile-nav button:nth-child(2)"))
  await activate(page, page.locator(".date-chip:not(.all-days)").first())
  const activity = page.locator('.activity-card[data-activity-id="synthetic-rail"]')
  await activate(page, activity.locator(".activity-main"))
  const inspector = page.getByRole("complementary", { name: "Selected" })
  await activate(page, inspector.getByText("Match a local GTFS feed", { exact: true }))
  await inspector.getByLabel("GTFS ZIP").setInputFiles({ name: "local-feed.zip", mimeType: "application/zip", buffer: Buffer.from(gtfsFixtureZip()) })
  await expect(inspector.getByText("Transit fixture", { exact: true })).toBeVisible()
  await expect(inspector.getByText(/Read on this device/)).toBeVisible()
  await toggleCheckbox(page, inspector.getByLabel("I have permission to retain this feed and use its timetable and any supplied route shapes."), true)
  await activate(page, inspector.getByRole("button", { name: "Find services" }))
  const addReference = inspector.getByRole("button", { name: "Use this route reference: JR from Fixture origin to Fixture destination" })
  await expect(addReference).toBeVisible()
  await expect(inspector.locator(".gtfs-candidate-stops")).toContainText("name matched")
  await expect(inspector).toContainText("2030-03-14 · Static 10:05–10:35 · not live")
  await activate(page, addReference)
  await expect(inspector).toContainText("Static GTFS route shape")
  await expect(inspector.getByLabel("Why is this fixed?")).toHaveCount(0)
  await expect(inspector).toContainText("Fixture origin · 1")
  expect(externalRequests).toEqual([])

  const stored = await page.evaluate(async () => {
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
    const findActivity = (scenario: Record<string, unknown>) => (scenario.days as Array<{ activities: Array<Record<string, unknown>> }>).flatMap((day) => day.activities).find((item) => item.id === "synthetic-rail")!
    const original = findActivity(baseline)
    const current = findActivity(active)
    const route = (current.segments as Array<Record<string, unknown>>).find((item) => item.id === "gtfs-route-reference:synthetic-rail")!
    const evidence = trip.evidence as Array<Record<string, unknown>>
    const routeEvidence = evidence.find((item) => item.id === (current.evidenceIds as string[]).find((id) => evidence.find((candidate) => candidate.id === id)?.field === "transport_geometry"))!
    const licenseEvidence = evidence.find((item) => (current.evidenceIds as string[]).includes(String(item.id)) && item.field === "transport_geometry_license")!
    const scheduleEvidence = evidence.filter((item) => (current.evidenceIds as string[]).includes(String(item.id)) && String(item.field).startsWith("transport.schedule.")).map((item) => ({ field: item.field, status: item.status, sourceUrl: item.sourceUrl, observedAt: item.observedAt, validUntil: item.validUntil })).sort((left, right) => String(left.field).localeCompare(String(right.field)))
    return {
      baselineQuality: (original.transport as Record<string, unknown>).geometryQuality,
      routeQuality: route.geometryQuality,
      geometryPoints: (route.geometry as unknown[]).length,
      departure: route.departure,
      arrival: route.arrival,
      durationMinutes: route.durationMinutes,
      durationStatus: route.durationStatus,
      serviceStatus: (current.transport as Record<string, unknown>).serviceStatus,
      boardAt: (current.transport as Record<string, unknown>).boardAt,
      sourceUrl: route.sourceUrl,
      sourceEvidence: routeEvidence?.status,
      sourceValidity: routeEvidence?.validUntil,
      licenseEvidence: licenseEvidence?.status,
      scheduleEvidence,
      immutableBaseline: baseline.id !== active.id && baseline.immutable === true,
    }
  })
  expect(stored).toMatchObject({
    baselineQuality: "unknown", routeQuality: "reference", geometryPoints: 3,
    departure: "10:05", arrival: "10:35", durationMinutes: 30, durationStatus: "verified",
    serviceStatus: "verified", boardAt: "Fixture origin · 1", sourceUrl: "https://transit.example/",
    sourceEvidence: "verified", sourceValidity: "2030-03-31T12:00:00.000Z", licenseEvidence: "unverified", immutableBaseline: true,
  })
  expect(stored.scheduleEvidence).toHaveLength(5)
  expect(stored.scheduleEvidence.every((item) => item.status === "verified" && item.sourceUrl === "https://transit.example/" && item.observedAt && item.validUntil === "2030-03-31T12:00:00.000Z")).toBe(true)
  await activate(page, page.locator(".mobile-nav button").nth(0))
  await expect(page.locator(".map-route-tray")).toContainText(/route reference/i)
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false)
  const accessibility = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
  expect(accessibility.violations.map((violation) => violation.id), JSON.stringify(accessibility.violations, null, 2)).toEqual([])
  if (testInfo.project.name === "chromium") {
    await expect(page.locator(".toast-message")).toHaveCount(0)
    await page.screenshot({ path: "evidence/screenshots/gtfs-route-reference-mobile.png", fullPage: false })
    await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.locator(".map-route-tray")).toContainText(/route reference/i)
    await page.screenshot({ path: "evidence/screenshots/gtfs-route-reference-desktop.png", fullPage: false })
  }
})

test("shape-less local GTFS shows ordered stop points with a schematic connection", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const externalRequests: string[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.hostname === "transit.example" || url.hostname === "creativecommons.org") externalRequests.push(url.href)
  })
  await page.locator('input[aria-label="Import data"]').setInputFiles({ name: "routing-fixture.zip", mimeType: "application/zip", buffer: Buffer.from(valhallaFixtureZip()) })
  await expect(page.getByRole("heading", { name: "Routing adapter fixture" })).toBeVisible()
  const languageButton = page.locator(".language-button")
  if ((await languageButton.innerText()).trim() === "EN") await activate(page, languageButton)
  await activate(page, page.locator(".mobile-nav button:nth-child(2)"))
  await activate(page, page.locator(".date-chip:not(.all-days)").first())
  const activity = page.locator('.activity-card[data-activity-id="synthetic-rail"]')
  await activate(page, activity.locator(".activity-main"))
  const inspector = page.getByRole("complementary", { name: "Selected" })
  await activate(page, inspector.getByText("Match a local GTFS feed", { exact: true }))
  await inspector.getByLabel("GTFS ZIP").setInputFiles({ name: "local-feed-without-shapes.zip", mimeType: "application/zip", buffer: Buffer.from(gtfsFixtureZip(false)) })
  await expect(inspector.getByText(/0 shapes/)).toBeVisible()
  await toggleCheckbox(page, inspector.getByLabel("I have permission to retain this feed and use its timetable and any supplied route shapes."), true)
  await activate(page, inspector.getByRole("button", { name: "Find services" }))
  const addSchedule = inspector.getByRole("button", { name: "Save schedule reference: JR from Fixture origin to Fixture destination" })
  await expect(addSchedule).toBeVisible()
  await expect(inspector).toContainText("2030-03-14 · Static 10:05–10:35 · not live")
  await expect(inspector).toContainText("shape absent · 3 stops shown schematically · actual path unknown")
  await activate(page, addSchedule)
  await expect(page.locator(".toast-message")).toContainText("Transit stops and a schematic connector saved. The actual route path is unknown; this schedule is static.")
  expect(externalRequests).toEqual([])

  const stored = await page.evaluate(async () => {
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
    const findActivity = (scenario: Record<string, unknown>) => (scenario.days as Array<{ activities: Array<Record<string, unknown>> }>).flatMap((day) => day.activities).find((item) => item.id === "synthetic-rail")!
    const original = findActivity(baseline)
    const current = findActivity(active)
    const transport = current.transport as Record<string, unknown>
    const evidence = trip.evidence as Array<Record<string, unknown>>
    const attachedEvidence = (current.evidenceIds as string[]).map((id) => evidence.find((item) => item.id === id)).filter(Boolean)
    return {
      geometryQuality: transport.geometryQuality,
      schedule: transport.operatorSchedule,
      geometrySegmentCount: ((current.segments as Array<Record<string, unknown>> | undefined) ?? []).filter((segment) => Array.isArray(segment.geometry) && segment.geometry.length > 1).length,
      scheduleEvidenceStatus: attachedEvidence.find((item) => typeof item?.field === "string" && item.field.startsWith("transport.schedule."))?.status,
      geometryEvidenceCount: attachedEvidence.filter((item) => item?.field === "transport_geometry").length,
      immutableBaseline: baseline.id !== active.id && baseline.immutable === true && JSON.stringify(findActivity(baseline)) === JSON.stringify(original),
    }
  })
  expect(stored).toMatchObject({
    geometryQuality: "schematic",
    schedule: { departure: "10:05", arrival: "10:35", durationMinutes: 30, boardAt: "Fixture origin · 1", exitAt: "Fixture destination · 3" },
    geometrySegmentCount: 1,
    scheduleEvidenceStatus: "verified",
    geometryEvidenceCount: 0,
    immutableBaseline: true,
  })
})

test("GTFS timetable references attach to one-segment route legs with only a schematic stop connector", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 })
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
    const baseline = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.baseScenarioId)!
    const day = (baseline.days as Array<Record<string, unknown>>)[0]
    day.date = "2030-03-14"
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
    segment.durationMinutes = null
    segment.durationStatus = "unknown"
    const transaction = db.transaction("stores", "readwrite")
    transaction.objectStore("stores").put({ ...store, id: "root" })
    await new Promise<void>((resolveWrite, rejectWrite) => {
      transaction.oncomplete = () => resolveWrite()
      transaction.onerror = () => rejectWrite(transaction.error)
      transaction.onabort = () => rejectWrite(transaction.error)
    })
    db.close()
  })
  await page.reload()
  const route = page.locator('.map-route-tray .route-tray-row[data-leg-id="pdx-walk-1-a-b"]')
  await activate(page, route)
  const inspector = page.getByRole("complementary", { name: "Selected" })
  await activate(page, inspector.getByText("Match a local GTFS feed", { exact: true }))
  await inspector.getByLabel("GTFS ZIP").setInputFiles({ name: "local-feed-without-shapes.zip", mimeType: "application/zip", buffer: Buffer.from(gtfsFixtureZip(false)) })
  await toggleCheckbox(page, inspector.getByLabel("I have permission to retain this feed and use its timetable and any supplied route shapes."), true)
  await activate(page, inspector.getByRole("button", { name: "Find services" }))
  const addSchedule = inspector.getByRole("button", { name: "Save schedule reference: JR from Fixture origin to Fixture destination" })
  await expect(addSchedule).toBeVisible()
  await activate(page, addSchedule)
  await expect(page.locator(".toast-message")).toContainText("Transit stops and a schematic connector saved. The actual route path is unknown; this schedule is static.")
  await expect(inspector.locator(".segment-detail")).toContainText("dotted schematic connector")
  await expect(inspector.locator(".segment-detail")).toContainText("Journey stops · 3")
  await expect(inspector.locator(".segment-detail")).toContainText("10:05")
  expect(await page.locator(".map-frame").getAttribute("data-selected-route-geometry")).toBe("true")
  const accessibility = await new AxeBuilder({ page }).include(".inspector").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
  expect(accessibility.violations.map((violation) => violation.id), JSON.stringify(accessibility.violations, null, 2)).toEqual([])
  if (testInfo.project.name === "chromium") await page.screenshot({ path: testInfo.outputPath("gtfs-schedule-only-leg.png"), fullPage: false })
  if (testInfo.project.name === "mobile-webkit") {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({ path: testInfo.outputPath("gtfs-schedule-only-leg-mobile.png"), fullPage: false })
  }

  const stored = await page.evaluate(async () => {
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
    const working = scenarios.find((item) => item.id === trip.activeScenarioId)!
    const original = ((baseline.days as Array<{ legs: Array<Record<string, unknown>> }>)[0].legs[0].segments as Array<Record<string, unknown>>)[0]
    const current = ((working.days as Array<{ legs: Array<Record<string, unknown>> }>)[0].legs[0].segments as Array<Record<string, unknown>>)[0]
    const evidence = trip.evidence as Array<Record<string, unknown>>
    return {
      baseline: { geometryQuality: original.geometryQuality, departure: original.departure, geometry: original.geometry },
      current: { geometryQuality: current.geometryQuality, departure: current.departure, arrival: current.arrival, distanceKm: current.distanceKm, geometry: current.geometry },
      scheduleEvidence: evidence.some((item) => typeof item.field === "string" && item.field.startsWith("transport.schedule.") && item.status === "verified"),
      geometryEvidenceCount: evidence.filter((item) => item.field === "transport_geometry").length,
      immutableBaseline: baseline.immutable === true && baseline.id !== working.id,
    }
  })
  expect(stored).toMatchObject({
    baseline: { geometryQuality: "unknown", departure: null, geometry: null },
    current: { geometryQuality: "schematic", departure: "10:05", arrival: "10:35", distanceKm: null, geometry: expect.any(Array) },
    scheduleEvidence: true,
    geometryEvidenceCount: 0,
    immutableBaseline: true,
  })
})
})

test("GTFS route reference saves to the selected transit segment inside a multimodal leg", async ({ page }) => {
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
    const baseline = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.baseScenarioId)!
    const day = (baseline.days as Array<Record<string, unknown>>)[0]
    day.date = "2030-03-14"
    const places = trip.places as Array<Record<string, unknown>>
    Object.assign(places.find((place) => place.id === "pdx-b")!, { coordinate: [0.001, 0.001] })
    Object.assign(places.find((place) => place.id === "pdx-c")!, { coordinate: [0.009, 0.008] })
    const leg = (day.legs as Array<Record<string, unknown>>)[0]
    leg.mode = "walk"
    leg.geometryQuality = "unknown"
    const template = structuredClone((leg.segments as Array<Record<string, unknown>>)[0])
    const segment = (values: Record<string, unknown>) => ({
      ...template,
      departure: null, arrival: null, durationMinutes: null, durationStatus: "unknown", distanceKm: null,
      geometry: null, geometryQuality: "unknown", geometryDirection: "unknown", geometrySourceUrl: null,
      geometrySourceName: null, geometrySourceRevision: null, geometrySourceModel: null, geometryDistanceKm: null,
      geometryDurationMinutes: null, geometryEndpointSnapMeters: null, boardAt: null, exitAt: null,
      operatorPolicy: null, sourceUrl: null, sourceName: null, transitStops: [], routeRelation: null,
      note: "Synthetic multimodal test segment; not travel guidance.",
      ...values,
    })
    leg.segments = [
      segment({ id: "fixture-import-walk", kind: "walk", mode: "walk", fromPlaceId: "pdx-a", toPlaceId: "pdx-b" }),
      segment({ id: "fixture-import-transfer", kind: "wait", mode: "transfer", fromPlaceId: "pdx-b", toPlaceId: "pdx-b", note: "Transfer wait time is unknown." }),
      segment({ id: "fixture-import-bus", kind: "ride", mode: "bus", fromPlaceId: "pdx-b", toPlaceId: "pdx-c", boardAt: "Fixture origin", exitAt: "Fixture destination" }),
    ]
    await new Promise<void>((resolveWrite, rejectWrite) => {
      const transaction = db.transaction("stores", "readwrite")
      transaction.objectStore("stores").put(store)
      transaction.oncomplete = () => resolveWrite()
      transaction.onerror = () => rejectWrite(transaction.error)
      transaction.onabort = () => rejectWrite(transaction.error)
    })
    db.close()
  })
  await page.reload({ waitUntil: "domcontentloaded" })
  await activate(page, page.getByRole("button", { name: "Trip map" }))
  const showJourneyDetails = page.getByTestId("map-route-details-toggle")
  if (await showJourneyDetails.isVisible() && await showJourneyDetails.getAttribute("aria-expanded") !== "true") await activate(page, showJourneyDetails)
  const route = page.locator('.map-route-tray .route-tray-row[data-leg-id="pdx-walk-1-a-b"]')
  await activate(page, route)
  const inspector = page.getByRole("complementary", { name: "Selected" })
  const segments = inspector.getByTestId("route-segment-detail")
  await expect(segments).toHaveCount(3)
  await expect(segments.nth(0)).toContainText("Walk")
  await expect(segments.nth(1)).toContainText("Transfer · Wait")
  await expect(segments.nth(2)).toContainText("Bus · Ride")
  const busImporter = segments.nth(2).locator(".gtfs-route-importer")
  await activate(page, busImporter.locator("summary"))
  await busImporter.getByLabel("GTFS ZIP").setInputFiles({ name: "local-bus-feed.zip", mimeType: "application/zip", buffer: Buffer.from(gtfsFixtureZip(false, 3)) })
  await toggleCheckbox(page, busImporter.getByLabel("I have permission to retain this feed and use its timetable and any supplied route shapes."), true)
  await activate(page, busImporter.getByRole("button", { name: "Find services" }))
  const saveBusService = busImporter.getByRole("button", { name: "Save schedule reference: BUS from Fixture origin to Fixture destination" })
  await expect(saveBusService).toBeVisible()
  await activate(page, saveBusService)
  await expect(page.locator(".toast-message")).toContainText("Transit stops and a schematic connector saved. The actual route path is unknown; this schedule is static.")

  const stored = await page.evaluate(async () => {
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
    const working = scenarios.find((item) => item.id === trip.activeScenarioId)!
    const baselineLeg = ((baseline.days as Array<Record<string, unknown>>)[0].legs as Array<Record<string, unknown>>)[0]
    const workingLeg = ((working.days as Array<Record<string, unknown>>)[0].legs as Array<Record<string, unknown>>)[0]
    const evidence = trip.evidence as Array<Record<string, unknown>>
    const segments = workingLeg.segments as Array<Record<string, unknown>>
    return {
      baselineImmutable: baseline.immutable === true && baseline.id !== working.id,
      baselineSegmentCount: (baselineLeg.segments as unknown[]).length,
      segmentCount: segments.length,
      walk: segments.find((item) => item.id === "fixture-import-walk"),
      transfer: segments.find((item) => item.id === "fixture-import-transfer"),
      bus: segments.find((item) => item.id === "fixture-import-bus"),
      scheduleEvidenceCount: evidence.filter((item) => typeof item.field === "string" && item.field.startsWith("transport.schedule.") && item.status === "verified").length,
      geometryEvidenceCount: evidence.filter((item) => item.field === "transport_geometry").length,
    }
  })
  expect(stored).toMatchObject({
    baselineImmutable: true,
    baselineSegmentCount: 3,
    segmentCount: 3,
    walk: { geometryQuality: "unknown", geometry: null, departure: null },
    transfer: { geometryQuality: "unknown", geometry: null, departure: null },
    bus: { mode: "bus", geometryQuality: "schematic", geometry: expect.any(Array), departure: "10:05", arrival: "10:35", durationMinutes: 30, boardAt: "Fixture origin · 1", exitAt: "Fixture destination · 3" },
    scheduleEvidenceCount: 5,
    geometryEvidenceCount: 0,
  })
})

test("accepts a regional pack above 200 MiB when browser storage has headroom", async ({ page }, testInfo) => {
  const sizeBytes = localMapPackPath ? statSync(resolve(localMapPackPath)).size : 0
  test.skip(!localMapPackPath || sizeBytes <= 200 * 1024 * 1024 || testInfo.project.name !== "chromium", "Requires a PMTiles pack over 200 MiB; runs only in Chromium.")
  test.setTimeout(240_000)
  await activate(page, page.getByRole("button", { name: /Trip tools and library|Trip library actions|여행 도구 및 보관함/ }))
  await page.locator('input[name="mapPack"]').setInputFiles(resolve(localMapPackPath!))
  await page.locator('input[name="attribution"]').fill(localMapPackAttribution)
  await page.locator('input[name="licenseUrl"]').fill("https://github.com/protomaps/basemaps/blob/main/LICENSE_DATA.md")
  await toggleCheckbox(page, page.locator('input[name="licensed"]'), true)
  await activate(page, page.locator(".map-pack-form button[type=submit]"))
  const mapSettings = page.locator(".tool-section").filter({ has: page.getByRole("heading", { name: /Offline & maps|오프라인 및 지도/ }) })
  await expect(mapSettings.getByText("Offline map stored on this device", { exact: true })).toBeVisible({ timeout: 180_000 })
  await expect(mapSettings).toContainText(`${(sizeBytes / 1_048_576).toFixed(1)} MiB`)
  await expect(mapSettings).toContainText("SHA-256")
})

test("weather forecast is an explicit, privacy-limited action", async ({ page }, testInfo) => {
  const target = await page.evaluate(async () => {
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
    const places = new Map((trip.places as Array<{ id: string; coordinate: [number, number] | null }>).map((place) => [place.id, place]))
    const days = scenario.days as Array<{ id: string; date: string; activities: Array<{ id: string; status: string; placeId: string | null; transport?: unknown }> }>
    let selected: { dayIndex: number; dayId: string; activityId: string } | null = null
    for (const [dayIndex, day] of days.entries()) {
      const activity = day.activities.find((item) => item.status === "planned" && !item.transport && item.placeId && places.get(item.placeId)?.coordinate)
      if (activity) { selected = { dayIndex, dayId: day.id, activityId: activity.id }; break }
    }
    if (!selected) throw new Error("Synthetic weather fixture needs one planned, mapped place.")
    const timeZone = trip.timezone as string
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date())
    const currentDate = new Map(parts.map((part) => [part.type, part.value]))
    const today = `${currentDate.get("year")}-${currentDate.get("month")}-${currentDate.get("day")}`
    const date = new Date(`${today}T00:00:00.000Z`)
    date.setUTCDate(date.getUTCDate() + 2)
    const visitDate = date.toISOString().slice(0, 10)
    const branch = structuredClone(scenario) as Record<string, unknown> & { days: typeof days }
    branch.id = "weather-browser-fixture"
    branch.name = "Weather browser fixture"
    branch.parentScenarioId = scenario.id
    branch.createdAt = new Date().toISOString()
    branch.immutable = false
    branch.edits = []
    branch.days = branch.days.map((day) => day.id === selected!.dayId ? { ...day, date: visitDate } : day)
    const tripIndex = (store.trips as Array<Record<string, unknown>>).findIndex((item) => item.id === trip.id)
    const trips = store.trips as Array<Record<string, unknown>>
    const nextTrip = { ...trip, scenarios: [...trip.scenarios as Array<Record<string, unknown>>, branch], activeScenarioId: branch.id }
    trips[tripIndex] = nextTrip
    const transaction = db.transaction("stores", "readwrite")
    transaction.objectStore("stores").put(store)
    await new Promise<void>((resolveWrite, rejectWrite) => {
      transaction.oncomplete = () => resolveWrite()
      transaction.onerror = () => rejectWrite(transaction.error)
    })
    db.close()
    return { ...selected, visitDate }
  })
  await page.reload()
  await mockOpenMeteoInPage(page, target.visitDate)
  await activate(page, page.locator(".date-chip:not(.all-days)").nth(target.dayIndex))
  await activate(page, page.locator(`[data-activity-id="${target.activityId}"] .activity-main`))
  const weather = page.locator(".weather-section")
  const requestButton = weather.getByRole("button", { name: /Get weather forecast/ })
  await expect(requestButton).toBeEnabled()
  await expect(weather).toContainText("Weather stays unknown until you request a forecast.")
  expect(await weatherRequestSummary(page)).toMatchObject({ count: 0 })
  await activate(page, requestButton)
  await expect(weather.locator(".weather-forecast-card")).toContainText("Light snow")
  await expect(weather).toContainText("Weather data: Open-Meteo")
  await expect(weather).toContainText("When requested, this location’s latitude/longitude and trip time zone go to Open-Meteo")
  expect(await weatherRequestSummary(page)).toEqual({ count: 1, keys: ["daily", "forecast_days", "latitude", "longitude", "timezone"], locationAndForecastOnly: true })
  if (testInfo.project.name === "chromium") await page.screenshot({ path: "/tmp/fieldtrip-weather-synthetic.png", fullPage: false })
})

test("theme, Korean labels and local offline shell remain usable", async ({ page }, testInfo) => {
  const viewportMeta = await page.locator('meta[name="viewport"]').getAttribute("content")
  expect(viewportMeta).toContain("viewport-fit=cover")
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute("href", "/fieldtrip-apple-touch.png")
  await expect(page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute("content", "yes")
  await activate(page, page.getByRole("button", { name: /Language · KO/ }))
  await expect(page.locator("html")).toHaveAttribute("lang", "ko")
  await expect(page.getByRole("navigation", { name: "날짜" })).toBeVisible()
  if ((page.viewportSize()?.width ?? 1440) < 600) await activate(page, page.getByRole("button", { name: "더보기" }))
  else await activate(page, page.getByRole("button", { name: /Trip tools and library|Trip library actions|여행 도구 및 보관함/ }))
  await activate(page, page.getByRole("button", { name: "dark", exact: true }))
  await expect(page.locator("html")).toHaveClass(/dark/)
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#25282a")
  const darkPanel = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
  expect(darkPanel.violations.map((violation) => ({ id: violation.id, impact: violation.impact, targets: violation.nodes.map((node) => node.target) }))).toEqual([])
  await page.screenshot({ path: `evidence/screenshots/${testInfo.project.name}-dark-ko.png`, fullPage: false })
  await activate(page, page.getByRole("button", { name: "light", exact: true }))
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#fafaf8")
})

test("tablet detail mode gives the map room and restores the plan on close", async ({ page, isMobile }) => {
  if (page.viewportSize()?.width !== 810 || isMobile) test.skip()
  await expect(page.getByRole("button", { name: "Trip map" })).toBeVisible()
  await expect(page.locator(".date-strip")).toBeVisible()
  await expect(page.locator(".map-status")).toBeVisible({ timeout: 15_000 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false)
  await page.screenshot({ path: "evidence/screenshots/tablet-810-layout.png", fullPage: false })
  await activate(page, page.locator(".activity-main").first())
  await expect(page.locator(".inspector")).toBeVisible()
  await expect(page.locator(".plan-pane")).toBeHidden()
  expect((await page.locator(".map-region").boundingBox())?.width ?? 0).toBeGreaterThan(700)
  await page.screenshot({ path: "evidence/screenshots/tablet-810-inspector.png", fullPage: false })
  await activate(page, page.locator(".inspector-head button"))
  await expect(page.locator(".plan-pane")).toBeVisible()
})

test("mobile sheet exposes one-handed Today actions without horizontal overflow", async ({ page, isMobile }) => {
  if (!isMobile) test.skip()
  await page.setViewportSize({ width: 390, height: 844 })
  const dateLabelsFit = await page.locator(".date-chip").evaluateAll((chips) => chips.every((chip) => {
    const chipRect = chip.getBoundingClientRect()
    return [...chip.querySelectorAll("span, strong")].every((label) => {
      const rect = label.getBoundingClientRect()
      return rect.left >= chipRect.left && rect.right <= chipRect.right && rect.top >= chipRect.top && rect.bottom <= chipRect.bottom
    })
  }))
  expect(dateLabelsFit).toBe(true)
  await activate(page, page.getByRole("button", { name: "Today" }))
  await expect(page.getByRole("heading", { name: "From here to what’s next" })).toBeVisible()
  await expect(page.locator(".map-frame")).toHaveAttribute("data-map-idle", "true")
  await expect(page.locator(".map-frame")).toHaveAttribute("data-selected-activity-id", "pdx-1-first")
  const firstPin = page.locator('.map-place-hit[data-place-id="pdx-a"]')
  await expect(firstPin.locator(".map-place-dot")).toHaveClass(/is-selected/)
  await expect(firstPin).toBeVisible()
  await expect.poll(async () => {
    const pinBox = await firstPin.boundingBox()
    const sheetBox = await page.locator("#plan-pane").boundingBox()
    return Boolean(pinBox && sheetBox && pinBox.y + pinBox.height < sheetBox.y)
  }).toBe(true)
  await expect(page.getByRole("button", { name: "+15 min" })).toBeVisible()
  const directions = page.getByRole("link", { name: "Open directions" })
  await expect(directions).toBeVisible()
  expect((await directions.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44)
  await page.screenshot({ path: "evidence/screenshots/mobile-today-390.png", fullPage: false })
  await activate(page, page.getByRole("button", { name: "Mark done" }))
  await expect(page.locator(".next-action-card h3")).toHaveText("Example stop 1B")
  await expect(page.locator(".map-frame")).toHaveAttribute("data-map-idle", "true")
  await expect(page.locator(".map-frame")).toHaveAttribute("data-selected-activity-id", "pdx-1-second")
  const nextPin = page.locator('.map-place-hit[data-place-id="pdx-b"]')
  await expect(nextPin.locator(".map-place-dot")).toHaveClass(/is-selected/)
  await expect(nextPin).toBeVisible()
  await expect.poll(async () => {
    const pinBox = await nextPin.boundingBox()
    const sheetBox = await page.locator("#plan-pane").boundingBox()
    return Boolean(pinBox && sheetBox && pinBox.y + pinBox.height < sheetBox.y)
  }).toBe(true)
  await expect(page.locator('.map-place-hit[data-place-id="pdx-a"] .map-place-dot')).not.toHaveClass(/is-selected/)
  await page.screenshot({ path: "evidence/screenshots/mobile-today-progress-390.png", fullPage: false })
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
  expect(overflow).toBe(false)
  await page.setViewportSize({ width: 375, height: 812 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false)
  await page.screenshot({ path: "evidence/screenshots/mobile-today-375.png", fullPage: false })
})

test("mobile Today keeps a mapped trip context when the selected day has no sourced point", async ({ page, isMobile }) => {
  if (!isMobile) test.skip()
  await page.setViewportSize({ width: 390, height: 844 })
  await seedLegacyRegressionTrip(page)
  await activate(page, page.getByRole("button", { name: "Today", exact: true }))
  await expect(page.locator(".map-frame")).toHaveAttribute("data-map-idle", "true")
  await expect(page.locator(".map-empty-geometry")).toBeVisible()
  await expect(page.locator(".map-empty-geometry strong")).toHaveText("No places or routes mapped today")
  const emptyMapNote = await page.locator(".map-empty-geometry").boundingBox()
  expect(emptyMapNote?.y ?? Infinity).toBeLessThan(120)
  expect(emptyMapNote?.height ?? Infinity).toBeLessThan(50)
  await expect.poll(() => page.locator(".map-frame").getAttribute("data-map-center"), { timeout: 5_000 }).not.toBe("0.00000,0.00000")
})

test("trip map filters days and modes, selects routes, compares baseline and plays plan time", async ({ page }, testInfo) => {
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
    const scenario = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.baseScenarioId)!
    const day = (scenario.days as Array<Record<string, unknown>>)[0]
    const leg = (day.legs as Array<Record<string, unknown>>)[0]
    const segments = leg.segments as Array<Record<string, unknown>>
    const walk = segments[0]
    Object.assign(walk, { departure: "09:00", arrival: "09:30", durationMinutes: 30, durationStatus: "planned", geometryQuality: "reference", geometryDirection: "forward", geometrySourceName: "Synthetic browser fixture", note: "Test-only line used to verify mode-filtered playback." })
    segments.push({
      ...walk,
      id: "fixture-bus-segment",
      kind: "ride",
      mode: "bus",
      departure: "09:15",
      arrival: "10:00",
      durationMinutes: 45,
      durationStatus: "planned",
      geometryQuality: "reference",
      geometryDirection: "forward",
      geometry: [[-122.681, 45.520], [-122.678, 45.527], [-122.674, 45.531]],
      geometrySourceName: "Synthetic browser fixture",
      geometrySourceRevision: "test-only",
      note: "Synthetic route used only to verify filters and playback.",
    })
    await new Promise<void>((resolveWrite, rejectWrite) => {
      const transaction = db.transaction("stores", "readwrite")
      transaction.objectStore("stores").put(store)
      transaction.oncomplete = () => resolveWrite()
      transaction.onerror = () => rejectWrite(transaction.error)
      transaction.onabort = () => rejectWrite(transaction.error)
    })
    db.close()
  })
  await page.reload({ waitUntil: "domcontentloaded" })
  await expect(page.getByRole("heading", { name: "Portland family weekend · test fixture" })).toBeVisible()
  const stop = page.locator(".activity-card").filter({ hasText: "Example stop 1B" })
  await activate(page, stop.getByRole("button", { name: "Skip" }))
  await expect(page.locator(".scenario-select option:checked")).toHaveText("Working plan")
  await expect(page.locator(".save-status")).toHaveAttribute("data-state", "saved")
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
    const places = trip.places as Array<Record<string, unknown>>
    const stop = structuredClone(places.find((place) => place.id === "pdx-b")!)
    Object.assign(stop, { id: "pdx-stop", name: "Example Bus Stop", coordinate: [-122.678, 45.527], coordinateKind: "representative_point" })
    places.push(stop)
    const template = structuredClone((leg.segments as Array<Record<string, unknown>>)[0])
    leg.segments = [
      {
        ...template, id: "fixture-walk-segment", kind: "walk", mode: "walk", fromPlaceId: "pdx-a", toPlaceId: "pdx-stop",
        departure: "09:00", arrival: "09:10", durationMinutes: 10, durationStatus: "planned", distanceKm: null,
        geometry: [[-122.681, 45.520], [-122.680, 45.523], [-122.678, 45.527]], geometryQuality: "reference", geometryDirection: "forward",
        boardAt: null, exitAt: null, operatorPolicy: null, sourceUrl: null, sourceName: "Synthetic browser fixture",
        geometrySourceName: "Synthetic browser fixture", geometrySourceRevision: "test-only", note: "Synthetic walk used only to verify mode-filtered playback.",
      },
      {
        ...template, id: "fixture-transfer-wait", kind: "wait", mode: "transfer", fromPlaceId: "pdx-stop", toPlaceId: "pdx-stop",
        departure: null, arrival: null, durationMinutes: null, durationStatus: "unknown", distanceKm: null,
        geometry: null, geometryQuality: "unknown", geometryDirection: "unknown", boardAt: null, exitAt: null, operatorPolicy: null,
        sourceUrl: null, sourceName: null, geometrySourceName: null, geometrySourceRevision: null,
        note: "Transfer wait time is unknown in this synthetic test.",
      },
      {
        ...template, id: "fixture-bus-segment", kind: "ride", mode: "bus", fromPlaceId: "pdx-stop", toPlaceId: "pdx-c",
        departure: "09:15", arrival: "10:15", durationMinutes: 60, durationStatus: "planned", distanceKm: null,
        geometry: [[-122.678, 45.527], [-122.674, 45.525], [-122.667, 45.515]], geometryQuality: "reference", geometryDirection: "forward",
        boardAt: "Example Bus Stop · Bay A", exitAt: "Example Children's Museum stop", operatorPolicy: null,
        sourceUrl: null, sourceName: "Synthetic browser fixture", geometrySourceName: "Synthetic browser fixture", geometrySourceRevision: "test-only",
        transitStops: [
          { id: "fixture-stop-a", sequence: 1, name: "Example Bus Stop", localName: null, coordinate: [-122.678, 45.527], coordinateQuality: "verified", sourceUrl: null, sourceName: "Synthetic browser fixture", sourceRevision: "test-only", attribution: null, license: null },
          { id: "fixture-stop-b", sequence: 2, name: "Example Park Stop", localName: null, coordinate: [-122.674, 45.525], coordinateQuality: "reference", sourceUrl: null, sourceName: "Synthetic browser fixture", sourceRevision: "test-only", attribution: "Synthetic browser fixture only", license: "test-only" },
          { id: "fixture-stop-c", sequence: 3, name: "Example Children's Museum stop", localName: null, coordinate: [-122.667, 45.515], coordinateQuality: "verified", sourceUrl: null, sourceName: "Synthetic browser fixture", sourceRevision: "test-only", attribution: null, license: null },
        ],
        routeRelation: {
          id: "relation:test-123", name: "Synthetic Bus Line", ref: "S-1", operator: "Synthetic Transit", routeType: "bus", directionInItinerary: "forward",
          orderedStops: ["Example Bus Stop", "Example Park Stop", "Example Children's Museum stop", "Synthetic Terminal", "Ambiguous exact-name stop"], sourceUrl: "https://www.openstreetmap.org/relation/123",
          transitStops: [
            { id: "fixture-route-node-a", sequence: 1, name: "Example Bus Stop", localName: null, coordinate: [-122.678, 45.527], coordinateQuality: "reference", sourceUrl: "https://www.openstreetmap.org/node/1001", sourceName: "OpenStreetMap stop/platform node", sourceRevision: "v1 · test-only", attribution: "© OpenStreetMap contributors", license: "ODbL 1.0" },
            { id: "fixture-route-node-b", sequence: 2, name: "Example Park Stop", localName: null, coordinate: [-122.674, 45.525], coordinateQuality: "reference", sourceUrl: "https://www.openstreetmap.org/node/1002", sourceName: "OpenStreetMap stop/platform node", sourceRevision: "v2 · test-only", attribution: "© OpenStreetMap contributors", license: "ODbL 1.0" },
            { id: "fixture-route-node-c", sequence: 3, name: "Example Children's Museum stop", localName: null, coordinate: [-122.667, 45.515], coordinateQuality: "reference", sourceUrl: "https://www.openstreetmap.org/node/1003", sourceName: "OpenStreetMap stop/platform node", sourceRevision: "v3 · test-only", attribution: "© OpenStreetMap contributors", license: "ODbL 1.0" },
            { id: "fixture-route-node-d", sequence: 4, name: "Synthetic Terminal", localName: null, coordinate: [-122.660, 45.510], coordinateQuality: "reference", sourceUrl: "https://www.openstreetmap.org/node/1004", sourceName: "OpenStreetMap stop/platform node", sourceRevision: "v4 · test-only", attribution: "© OpenStreetMap contributors", license: "ODbL 1.0" },
            { id: "fixture-route-node-ambiguous", sequence: 5, name: "Ambiguous exact-name stop", localName: null, coordinate: null, coordinateQuality: "unknown", sourceUrl: null, sourceName: "Ambiguous exact-name match · 2 candidates · not plotted", sourceRevision: null, attribution: null, license: null },
          ],
        },
        note: "Synthetic bus route used only to verify segment labels and mode-filtered playback.",
      },
    ]
    const alternateScenario = structuredClone(scenario) as Record<string, unknown>
    alternateScenario.id = "scenario:comparison-test"
    alternateScenario.name = "Alternate comparison fixture"
    alternateScenario.immutable = false
    ;(trip.scenarios as Array<Record<string, unknown>>).push(alternateScenario)
    await new Promise<void>((resolveWrite, rejectWrite) => {
      const transaction = db.transaction("stores", "readwrite")
      transaction.objectStore("stores").put(store)
      transaction.oncomplete = () => resolveWrite()
      transaction.onerror = () => rejectWrite(transaction.error)
      transaction.onabort = () => rejectWrite(transaction.error)
    })
    db.close()
  })
  await page.reload({ waitUntil: "domcontentloaded" })
  await expect(page.locator(".scenario-select option:checked")).toHaveText("Working plan")
  if ((page.viewportSize()?.width ?? 1440) < 600) await activate(page, page.getByRole("button", { name: "Map", exact: true }))
  await activate(page, page.getByRole("button", { name: "Trip map" }))
  const mapFrame = page.locator(".map-frame")
  await expect(mapFrame).toHaveAttribute("data-visible-days", "5")
  await expect(mapFrame).toHaveAttribute("data-transit-stop-count", "3")
  await expect(mapFrame).toHaveAttribute("data-transit-boarding-count", "1")
  await expect(mapFrame).toHaveAttribute("data-transit-exit-count", "1")
  const routeDetailsToggle = page.getByTestId("map-route-details-toggle")
  if ((page.viewportSize()?.width ?? 1440) < 600) {
    await expect(routeDetailsToggle).toHaveAttribute("aria-expanded", "false")
    await expect(page.locator(".map-route-tray .route-tray-row").first()).toBeHidden()
    await activate(page, routeDetailsToggle)
    await expect(routeDetailsToggle).toHaveAttribute("aria-expanded", "true")
    await expect(page.locator(".map-route-tray .route-tray-row").first()).toBeVisible()
  }
  if (testInfo.project.name === "mobile-webkit") {
    const providerNote = page.locator(".map-provider-note")
    await expect(providerNote).toBeVisible()
    const intersects = (first: { x: number; y: number; width: number; height: number }, second: { x: number; y: number; width: number; height: number }) => first.x < second.x + second.width && first.x + first.width > second.x && first.y < second.y + second.height && first.y + first.height > second.y
    for (const width of [390, 375, 320]) {
      await page.setViewportSize({ width, height: 844 })
      const noteBox = await providerNote.boundingBox()
      expect(noteBox).not.toBeNull()
      for (const control of await page.locator(".map-status-pills > *").all()) {
        if (!await control.isVisible()) continue
        const controlBox = await control.boundingBox()
        expect(controlBox).not.toBeNull()
        expect(intersects(noteBox!, controlBox!)).toBe(false)
      }
      if (width === 390) await page.screenshot({ path: "evidence/screenshots/mobile-map-provider-disclosure.png", fullPage: false })
    }
    await page.setViewportSize({ width: 390, height: 844 })
  }
  const firstPlaceMarker = page.locator('.map-place-hit[data-place-id="pdx-a"]')
  const secondPlaceMarker = page.locator('.map-place-hit[data-place-id="pdx-b"]')
  const thirdPlaceMarker = page.locator('.map-place-hit[data-place-id="pdx-c"]')
  const intermediateStopMarker = page.locator('.map-place-hit[data-place-id="pdx-stop"]')
  await expect(firstPlaceMarker).toHaveAttribute("data-stop-order", "1")
  await expect(firstPlaceMarker).toHaveAttribute("data-visit-count", "3")
  await expect(firstPlaceMarker.locator(".map-place-repeat-count")).toHaveText("×3")
  await expect(firstPlaceMarker).toHaveAttribute("title", /Day 1 · stop 01, Day 2 · stop 02, Day 3 · stop 03/)
  await expect(firstPlaceMarker).toHaveAttribute("aria-label", /Day 1 · Stop 01: Example Garden/)
  await expect(firstPlaceMarker).toHaveAttribute("data-stop-day-id", "day:portland-1")
  await expect(thirdPlaceMarker).toHaveAttribute("data-stop-order", "3")
  await expect(intermediateStopMarker).toHaveAttribute("data-visit-count", "1")
  expect(await intermediateStopMarker.getAttribute("data-stop-order")).toBeNull()
  // Skipping the second stop replans it later; its pin follows the updated itinerary sequence.
  await expect(secondPlaceMarker).toHaveAttribute("data-stop-order", "3")
  await expect(secondPlaceMarker).toHaveAttribute("data-stop-day-id", "day:portland-4")
  if (testInfo.project.name === "chromium") {
    await expect(mapFrame).toHaveAttribute("data-map-idle", "true")
    await expect(page.getByTestId("map-status")).not.toContainText("Loading map")
    await page.screenshot({ path: "evidence/screenshots/trip-map-stop-order.png", fullPage: false })
  }
  const mapColorMode = page.getByTestId("route-color-mode")
  const mapColorDay = page.getByTestId("route-color-day")
  await expect(mapColorDay).toHaveAttribute("aria-pressed", "true")
  await expect(mapColorDay).toHaveAccessibleName("Day")
  await expect(mapColorMode).toHaveAccessibleName(/^(Travel mode|Mode)$/)
  await expect(mapColorDay.locator(".map-color-swatch i")).toHaveCount(3)
  await expect(mapColorMode.locator(".map-color-swatch i")).toHaveCount(3)
  await activate(page, mapColorMode)
  await expect(mapFrame).toHaveAttribute("data-route-color-by", "mode")
  await expect(mapColorMode).toHaveAttribute("aria-pressed", "true")
  if (testInfo.project.name === "chromium") await page.screenshot({ path: "evidence/screenshots/trip-map-mode-colors.png", fullPage: false })
  await activate(page, mapColorDay)
  await expect(mapFrame).toHaveAttribute("data-route-color-by", "day")
  const modeFilters = page.locator(".mode-filter-strip .map-filter-chip")
  await expect(modeFilters).toHaveCount(4)
  const busModeChip = page.locator('.mode-filter-strip .map-filter-chip[data-mode="bus"]')
  await expect(busModeChip).toBeVisible()
  const busModeBox = await busModeChip.boundingBox()
  expect(busModeBox).not.toBeNull()
  const busModeHit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest(".map-filter-chip")?.getAttribute("data-mode") ?? null, { x: busModeBox!.x + busModeBox!.width / 2, y: busModeBox!.y + busModeBox!.height / 2 })
  expect(busModeHit).toBe("bus")
  await activate(page, busModeChip)
  await activate(page, page.locator('.mode-filter-strip .map-filter-chip[data-mode="transfer"]'))
  await expect(mapFrame).toHaveAttribute("data-visible-modes", "walk")
  const modesInVisibleRouteRows = await page.locator(".map-route-tray .route-tray-row").evaluateAll((rows) => rows.map((row) => (row.getAttribute("data-modes") ?? "").split(",").filter(Boolean)))
  expect(modesInVisibleRouteRows.length).toBeGreaterThan(0)
  expect(modesInVisibleRouteRows.every((modes) => modes.includes("walk") && !modes.includes("bus"))).toBe(true)
  await activate(page, page.locator(".mode-filter-strip .map-filter-chip").first())
  await expect(mapFrame).toHaveAttribute("data-visible-modes", "all")
  const playbackSlider = page.locator(".time-scrubber input[type='range']")
  await setRangeValue(playbackSlider, 9 * 60 + 20)
  const overlapPlaybackPosition = page.getByTestId("map-playback-position")
  await expect(overlapPlaybackPosition).toHaveAttribute("data-playback-segment-id", "fixture-bus-segment")
  await expect(overlapPlaybackPosition).toHaveAttribute("data-playback-mode", "bus")
  await expect(overlapPlaybackPosition).toHaveCSS("background-color", "rgb(81, 112, 139)")
  await activate(page, mapColorMode)
  await expect(overlapPlaybackPosition).toHaveCSS("background-color", "rgb(128, 100, 154)")
  await activate(page, mapColorDay)
  for (const modeChip of await page.locator(".mode-filter-strip .map-filter-chip[data-mode]").all()) {
    if (await modeChip.getAttribute("data-mode") !== "bus") await activate(page, modeChip)
  }
  await expect(mapFrame).toHaveAttribute("data-visible-modes", "bus")
  await playbackSlider.focus()
  await playbackSlider.press("ArrowRight")
  const busPlaybackPosition = page.getByTestId("map-playback-position")
  await expect(busPlaybackPosition).toBeVisible()
  if ((page.viewportSize()?.width ?? 1440) < 600 && await page.locator(".inspector").isVisible()) {
    await activate(page, page.locator(".inspector").getByRole("button", { name: "Close" }))
    await expect(page.locator(".inspector")).toHaveCount(0)
  }
  const busPlaybackCoordinate = await busPlaybackPosition.getAttribute("data-coordinate")
  expect(busPlaybackCoordinate).not.toBeNull()
  const busPlaybackFilter = page.locator('.mode-filter-strip .map-filter-chip[data-mode="bus"]')
  await expect(busPlaybackFilter).toBeVisible()
  const busPlaybackFilterBox = await busPlaybackFilter.boundingBox()
  expect(busPlaybackFilterBox).not.toBeNull()
  const busPlaybackFilterHit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest(".map-filter-chip")?.getAttribute("data-mode") ?? null, { x: busPlaybackFilterBox!.x + busPlaybackFilterBox!.width / 2, y: busPlaybackFilterBox!.y + busPlaybackFilterBox!.height / 2 })
  expect(busPlaybackFilterHit).toBe("bus")
  if (testInfo.project.name === "mobile-webkit") {
    const mobileRouteSteps = page.locator(".map-route-tray .route-tray-step")
    await expect(mobileRouteSteps).toHaveCount(1)
    await expect(mobileRouteSteps.last().locator(".route-tray-step-stops")).toContainText("Board Example Bus Stop · Bay A · Exit Example Children's Museum stop")
    await expect(mobileRouteSteps.last().locator(".route-tray-step-stops")).toBeInViewport({ ratio: 0.5 })
  }
  if (testInfo.project.name === "mobile-webkit") await page.screenshot({ path: "evidence/screenshots/mobile-map-bus-filter.png", fullPage: false })
  await activate(page, busPlaybackFilter)
  await expect(mapFrame).toHaveAttribute("data-visible-modes", "")
  await expect(page.getByTestId("map-playback-position")).toHaveCount(0)
  await activate(page, page.locator('.mode-filter-strip .map-filter-chip[data-mode="walk"]'))
  await expect(mapFrame).toHaveAttribute("data-visible-modes", "walk")
  await setRangeValue(playbackSlider, 9 * 60)
  await expect(page.getByTestId("map-playback-position")).toBeVisible()
  const walkPlaybackCoordinate = await page.getByTestId("map-playback-position").getAttribute("data-coordinate")
  expect(walkPlaybackCoordinate).not.toBeNull()
  expect(walkPlaybackCoordinate).not.toBe(busPlaybackCoordinate)
  await activate(page, page.locator('.mode-filter-strip .map-filter-chip[data-mode="walk"]'))
  await activate(page, page.locator('.mode-filter-strip .map-filter-chip[data-mode="transfer"]'))
  await expect(mapFrame).toHaveAttribute("data-visible-modes", "transfer")
  await expect(page.getByTestId("map-playback-position")).toHaveCount(0)
  await activate(page, modeFilters.first())
  await expect(mapFrame).toHaveAttribute("data-visible-modes", "all")
  await setRangeValue(playbackSlider, 9 * 60)
  const dayFilter = page.locator(".map-filter-strip[aria-label='Days shown']")
  const selectedDayBeforeMapFilter = await mapFrame.getAttribute("data-selected-day-id")
  await activate(page, dayFilter.locator(".map-day-chip").first())
  await expect(page.locator(".map-route-tray .map-tray-title > span")).toHaveText("Trip · 4/5 days")
  await expect.poll(() => mapFrame.getAttribute("data-selected-day-id")).not.toBe(selectedDayBeforeMapFilter)
  await expect(page.locator(".date-strip .date-chip[aria-current='date']")).toContainText("DAY 02")
  await activate(page, dayFilter.locator(".map-filter-chip").first())
  await expect(page.locator(".map-route-tray .map-tray-title > span")).toHaveText("Trip · 5/5 days")
  const comparison = page.getByTestId("baseline-map-toggle")
  await expect(comparison).toBeVisible()
  await activate(page, comparison)
  await expect(comparison).toHaveAttribute("aria-pressed", "true")
  await expect(mapFrame).toHaveAttribute("data-baseline-segment-count", "11")
  const comparisonSelect = page.getByTestId("map-comparison-scenario")
  await expect(comparisonSelect).toBeVisible()
  await comparisonSelect.selectOption("scenario:comparison-test")
  await expect(comparisonSelect).toHaveValue("scenario:comparison-test")
  await expect(comparison).toContainText("Comparing another plan")
  const mapKey = page.getByTestId("map-geometry-key")
  await activate(page, mapKey.locator("summary"))
  await expect(mapKey.locator(".map-geometry-key-item").last()).toHaveText("Compared plan")
  await expect(mapKey).toContainText("Board / exit")
  await expect(mapKey.locator(".map-geometry-key-item").last()).toHaveAttribute("title", "Compared baseline scenario")
  await activate(page, mapKey.locator("summary"))
  await comparisonSelect.selectOption("")
  await expect(comparison).toHaveAttribute("aria-pressed", "false")
  const firstRoute = page.locator(".map-route-tray .route-tray-row[data-leg-id]").first()
  await expect(firstRoute.locator(".route-tray-step")).toHaveCount(3)
  await expect(firstRoute.locator(".route-tray-step").nth(0)).toContainText("09:00 → 09:10")
  await expect(firstRoute.locator(".route-tray-step").nth(1)).toContainText("Time unknown")
  await expect(firstRoute.locator(".route-tray-step").nth(2)).toContainText("Board Example Bus Stop · Bay A")
  await expect(firstRoute.locator(".route-tray-step").nth(2)).toContainText("Stops Example Bus Stop → Example Park Stop · +1")
  const routeId = await firstRoute.getAttribute("data-leg-id")
  await activate(page, firstRoute)
  await expect(mapFrame).toHaveAttribute("data-selected-leg-id", routeId ?? "")
  await expect(page.locator('[data-testid="map-journey-endpoint-marker"]')).toHaveCount(2)
  await expect(page.locator('[data-testid="map-journey-endpoint-marker"][data-endpoint-role="boarding"]')).toHaveCount(1)
  await expect(page.locator('[data-testid="map-journey-endpoint-marker"][data-endpoint-role="exit"]')).toHaveCount(1)
  const endpointMarkerWidths = await page.locator('[data-testid="map-journey-endpoint-marker"]').evaluateAll((markers) => markers.map((marker) => marker.getBoundingClientRect().width))
  expect(endpointMarkerWidths.every((width) => width <= 64), 'board/exit markers should stay compact: ' + endpointMarkerWidths.join(', ')).toBe(true)
  const routeSegments = page.getByTestId("route-segment-detail")
  await expect(routeSegments).toHaveCount(3)
  const busGtfsImporter = routeSegments.nth(2).locator(".gtfs-route-importer")
  await expect(busGtfsImporter.locator("summary")).toHaveText("Match a local GTFS feed")
  await expect(routeSegments.nth(0).locator(".gtfs-route-importer")).toHaveCount(0)
  const focusBusSegment = routeSegments.nth(2).getByTestId("focus-segment-on-map")
  await activate(page, focusBusSegment)
  await expect(mapFrame).toHaveAttribute("data-selected-segment-id", "fixture-bus-segment")
  await expect(routeSegments.nth(2)).toHaveAttribute("data-selected-segment", "true")
  await expect(routeSegments.nth(0)).toHaveAttribute("data-selected-segment", "false")
  await expect(page.getByTestId("playback-position-label")).toHaveText("09:15")
  await expect(mapFrame).toHaveAttribute("data-map-idle", "true")
  const focusWalkSegment = routeSegments.nth(0).getByTestId("focus-segment-on-map")
  await activate(page, focusWalkSegment)
  await expect(mapFrame).toHaveAttribute("data-selected-segment-id", "fixture-walk-segment")
  await expect(page.getByTestId("playback-position-label")).toHaveText("09:00")
  await expect(mapFrame).toHaveAttribute("data-map-idle", "true")
  await expect(mapFrame).toHaveAttribute("data-source-route-stop-count", "0")
  await expect(page.locator(".map-geometry-key")).not.toContainText("Source route stops")
  await expect(routeSegments.nth(0).locator(".segment-endpoint-flow")).toHaveText(/Example Garden\s*→\s*Example Bus Stop/)
  await expect(routeSegments.nth(1).locator(".segment-title")).toHaveText(/Transfer\s*·\s*wait/i)
  await expect(routeSegments.nth(1).locator(".inspector-facts")).toContainText(/unknown/i)
  await expect(routeSegments.nth(2).locator(".segment-endpoint-flow")).toHaveText(/Example Bus Stop\s*→\s*Example Children's Museum/)
  await expect(routeSegments.nth(2).locator(".inspector-facts")).toContainText("Example Bus Stop · Bay A")
  await expect(routeSegments.nth(2).locator(".inspector-facts")).toContainText("Example Children's Museum stop")
  await expect(routeSegments.nth(2).locator(".segment-endpoint-evidence")).toContainText("entrance unconfirmed")
  const mappedTransitStops = routeSegments.nth(2).locator(".segment-transit-stops:not(.segment-source-route-stops) li")
  await expect(mappedTransitStops).toHaveCount(3)
  await expect(routeSegments.nth(2).getByTestId("journey-transit-stop-sequence").locator(".transit-stop-role").first()).toHaveText("BOARD")
  await expect(routeSegments.nth(2).getByTestId("journey-transit-stop-sequence").locator(".transit-stop-role").last()).toHaveText("EXIT")
  await expect(mappedTransitStops.nth(1)).toContainText("Example Park Stop")
  await expect(mappedTransitStops.nth(1)).toContainText("reference point")
  await expect(routeSegments.nth(2).locator(".segment-transit-stops:not(.segment-source-route-stops) .transit-stop-source")).toHaveText("Synthetic browser fixture only · test-only")
  const relationStopOrder = routeSegments.nth(2).getByTestId("source-route-stop-order")
  await expect(relationStopOrder.locator("summary")).toHaveText("Source route stop order · 5")
  await relationStopOrder.locator("summary").click()
  await expect(relationStopOrder.locator("li")).toHaveCount(5)
  await expect(relationStopOrder).toContainText("The stop list above belongs to this journey segment.")
  await expect(relationStopOrder.locator("li").nth(3)).toContainText("Synthetic Terminal")
  await expect(relationStopOrder.locator("li").nth(1)).toContainText("reference point")
  await expect(relationStopOrder.locator("li").nth(1)).toContainText("OpenStreetMap stop/platform node")
  await expect(relationStopOrder.locator("li").last()).toContainText("map point unconfirmed · Ambiguous exact-name match · 2 candidates · not plotted")
  if (testInfo.project.name === "chromium") await page.screenshot({ path: "evidence/screenshots/source-route-stops-desktop.png", fullPage: false })
  if (testInfo.project.name === "mobile-webkit") await page.screenshot({ path: "evidence/screenshots/source-route-stops-mobile.png", fullPage: false })
  await relationStopOrder.locator("summary").click()
  await routeSegments.nth(2).locator(".segment-transit-stops:not(.segment-source-route-stops)").scrollIntoViewIfNeeded()
  if (testInfo.project.name === "chromium") await page.screenshot({ path: "evidence/screenshots/transit-stops-segment-desktop.png", fullPage: false })
  if (testInfo.project.name === "mobile-webkit") await page.screenshot({ path: "evidence/screenshots/transit-stops-segment-mobile.png", fullPage: false })
  if ((page.viewportSize()?.width ?? 1440) < 600) {
    await expect(mapFrame).toHaveAttribute("data-selected-route-geometry", "true")
    await expect(page.locator(".inspector")).toBeVisible()
    await expect(page.locator(".map-route-tray")).toBeHidden()
    const inspectorTop = await page.locator(".inspector").evaluate((element) => element.getBoundingClientRect().top)
    const mapFrameRect = await mapFrame.boundingBox()
    expect(mapFrameRect).not.toBeNull()
    expect(inspectorTop - mapFrameRect!.y).toBeGreaterThan(mapFrameRect!.height * 0.25)
  }
  if (testInfo.project.name === "chromium") {
    const dayTabs = page.locator(".date-strip .date-chip:not(.all-days)")
    await expect(page.locator(".inspector")).toBeVisible()
    await dayTabs.nth(1).click()
    await expect(page.locator(".inspector")).toHaveCount(0)
    await expect(dayTabs.nth(1)).toHaveAttribute("aria-current", "date")
    await dayTabs.nth(0).click()
    await dayTabs.nth(3).click()
    await expect(mapFrame).toHaveAttribute("data-visible-days", "1")
    const dayFourRepeat = page.locator('.map-place-hit[data-place-id="pdx-b"]')
    await expect(dayFourRepeat).toHaveAttribute("data-stop-day-id", "day:portland-4")
    await expect(dayFourRepeat).toHaveAttribute("data-visit-orders", /Day 4 · stop 03/)
    await expect(dayFourRepeat).toHaveAttribute("aria-label", /Day 4 · Stop 03: Example Bookshop/)
    await dayTabs.nth(0).click()
  }
  if ((page.viewportSize()?.width ?? 1440) < 600) await activate(page, page.getByRole("button", { name: "Close" }))
  await activate(page, page.getByRole("button", { name: "Trip map" }))
  const playbackClock = page.getByTestId("playback-position-label")
  await expect(page.getByTestId("playback-scope-trip")).toBeVisible()
  await activate(page, page.getByTestId("playback-scope-trip"))
  await expect(page.locator(".time-scrubber")).toHaveAttribute("data-playback-scope", "trip")
  await expect(playbackSlider).toHaveAttribute("max", "7199")
  for (const modeChip of await page.locator(".mode-filter-strip .map-filter-chip[data-mode]").all()) {
    if (await modeChip.getAttribute("data-mode") !== "bus") await activate(page, modeChip)
  }
  await expect(mapFrame).toHaveAttribute("data-visible-modes", "bus")
  await setRangeValue(playbackSlider, 9 * 60 + 30)
  const tripBusPlaybackPosition = page.getByTestId("map-playback-position")
  await expect(tripBusPlaybackPosition).toBeVisible()
  await expect(tripBusPlaybackPosition).toHaveAttribute("data-playback-day-id", "day:portland-1")
  await activate(page, page.locator(".mode-filter-strip .map-filter-chip").first())
  await expect(mapFrame).toHaveAttribute("data-visible-modes", "all")
  await setRangeValue(playbackSlider, 23 * 60 + 45)
  await expect(playbackClock).toHaveText("Day 1 · 23:45")
  await activate(page, page.getByRole("button", { name: "Play planned route" }))
  await expect(mapFrame).toHaveAttribute("data-selected-day-id", "day:portland-2", { timeout: 3_000 })
  await expect(playbackClock).toHaveText(/^Day 2 · \d{2}:\d{2}$/)
  expect(Number(await playbackSlider.inputValue())).toBeGreaterThanOrEqual(24 * 60)
  await activate(page, page.getByRole("button", { name: "Pause route playback" }))
  await activate(page, page.getByTestId("playback-scope-day"))
  await expect(page.locator(".time-scrubber")).toHaveAttribute("data-playback-scope", "day")
  await activate(page, page.locator(".date-strip .date-chip:not(.all-days)").first())
  await expect(mapFrame).toHaveAttribute("data-selected-day-id", "day:portland-1")
  await setRangeValue(playbackSlider, 9 * 60)
  await playbackSlider.focus()
  await playbackSlider.press("ArrowRight")
  await playbackSlider.press("ArrowRight")
  await playbackSlider.press("ArrowRight")
  await expect(playbackClock).toHaveText("09:45")
  const playhead = page.locator(".map-plan-playhead")
  await expect(playhead).toHaveCount(1)
  const firstPlayheadPosition = await playhead.boundingBox()
  expect(firstPlayheadPosition, "the planned cursor must be visible on the map during a routed segment").not.toBeNull()
  await setRangeValue(playbackSlider, 10 * 60)
  await expect(playbackClock).toHaveText("10:00")
  const secondPlayheadPosition = await playhead.boundingBox()
  expect(secondPlayheadPosition, "the planned cursor remains visible during the sourced bus segment").not.toBeNull()
  const cursorMovement = Math.hypot(
    secondPlayheadPosition!.x - firstPlayheadPosition!.x,
    secondPlayheadPosition!.y - firstPlayheadPosition!.y,
  )
  expect(cursorMovement, "the cursor follows the sourced route geometry, not only the clock").toBeGreaterThan(0.5)
  const play = page.getByRole("button", { name: "Play planned route" })
  await expect(play).toBeVisible()
  await activate(page, play)
  const clockAtPlay = await playbackClock.textContent()
  await expect.poll(() => playbackClock.textContent(), { timeout: 2_000 }).not.toBe(clockAtPlay)
  await activate(page, page.getByRole("button", { name: "Pause route playback" }))
  if ((page.viewportSize()?.width ?? 1440) < 600) {
    const mobileScrubber = page.locator(".time-scrubber")
    const mobileSlider = mobileScrubber.locator("input[type='range']")
    await expect(mobileScrubber).toBeVisible()
    await setRangeValue(mobileSlider, 10 * 60)
    await mobileSlider.focus()
    await mobileSlider.press("ArrowRight")
    await expect(mobileScrubber).toBeVisible()
    await expect(page.locator(".inspector")).toHaveCount(0)
    await expect(playhead).toHaveCount(1)
  }
  if (testInfo.project.name === "chromium") await page.screenshot({ path: "evidence/screenshots/trip-map-comparison-playback.png", fullPage: false })
  if ((page.viewportSize()?.width ?? 1440) < 600) {
    await activate(page, page.getByRole("button", { name: "Today" }))
    await expect(page.locator(".app-shell")).toHaveAttribute("data-section", "today")
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  }
})

test("Today exposes external directions for the next stop without changing route evidence", async ({ page }, testInfo) => {
  await activate(page, page.getByRole("button", { name: "Today" }))
  const directions = page.getByRole("link", { name: "Open directions" })
  await expect(directions).toBeVisible()
  await expect(directions).toHaveAttribute("target", "_blank")
  await expect(directions).toHaveAttribute("rel", "noopener noreferrer")
  const href = new URL(await directions.getAttribute("href") ?? "")
  expect(href.origin).toBe("https://www.google.com")
  expect(href.pathname).toBe("/maps/dir/")
  expect(href.searchParams.get("destination")).toBe("45.52,-122.681")

  if (testInfo.project.name === "chromium") {
    await expect(page.locator(".map-status")).not.toContainText("Loading map")
    await expect(page.locator(".toast-message")).toHaveCount(0)
    await page.screenshot({ path: "evidence/screenshots/today-directions-desktop.png", fullPage: false })
    const accessibility = await new AxeBuilder({ page }).include(".today-panel").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
    expect(accessibility.violations.map((violation) => ({ id: violation.id, impact: violation.impact, targets: violation.nodes.map((node) => node.target) }))).toEqual([])
    await page.context().route("https://www.google.com/maps/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<title>Directions fixture</title>" }))
    const popupPromise = page.waitForEvent("popup")
    await activate(page, directions)
    const popup = await popupPromise
    await expect(popup).toHaveURL(href.href)
    await popup.close()
  }
})

test("mobile map keeps a selected multimodal journey readable", async ({ page, isMobile }, testInfo) => {
  if (!isMobile) test.skip()
  await page.setViewportSize({ width: 390, height: 844 })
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
    const scenario = (trip.scenarios as Array<Record<string, unknown>>).find((item) => item.id === trip.baseScenarioId)!
    const day = (scenario.days as Array<Record<string, unknown>>)[0]
    const leg = (day.legs as Array<Record<string, unknown>>)[0]
    const places = trip.places as Array<Record<string, unknown>>
    const intermediate = structuredClone(places.find((place) => place.id === "pdx-b")!)
    Object.assign(intermediate, { id: "pdx-mobile-stop", name: "Example Transfer Stop", coordinate: [-122.678, 45.527], coordinateKind: "representative_point" })
    places.push(intermediate)
    const template = structuredClone((leg.segments as Array<Record<string, unknown>>)[0])
    leg.segments = [
      {
        ...template, id: "mobile-walk-segment", kind: "walk", mode: "walk", fromPlaceId: "pdx-a", toPlaceId: "pdx-mobile-stop",
        departure: "09:00", arrival: "09:10", durationMinutes: 10, durationStatus: "planned", distanceKm: null,
        geometry: [[-122.681, 45.520], [-122.680, 45.523], [-122.678, 45.527]], geometryQuality: "reference", geometryDirection: "forward",
        boardAt: null, exitAt: null, operatorPolicy: null, sourceUrl: null, sourceName: "Synthetic browser fixture",
        geometrySourceName: "Synthetic browser fixture", geometrySourceRevision: "test-only", note: "Test-only walk.",
      },
      {
        ...template, id: "mobile-transfer-wait", kind: "wait", mode: "transfer", fromPlaceId: "pdx-mobile-stop", toPlaceId: "pdx-mobile-stop",
        departure: null, arrival: null, durationMinutes: null, durationStatus: "unknown", distanceKm: null,
        geometry: null, geometryQuality: "unknown", geometryDirection: "unknown", boardAt: null, exitAt: null, operatorPolicy: null,
        sourceUrl: null, sourceName: null, geometrySourceName: null, geometrySourceRevision: null, note: "Wait time unknown.",
      },
      {
        ...template, id: "mobile-bus-segment", kind: "ride", mode: "bus", fromPlaceId: "pdx-mobile-stop", toPlaceId: "pdx-c",
        departure: "09:15", arrival: "10:15", durationMinutes: 60, durationStatus: "planned", distanceKm: null,
        geometry: [[-122.678, 45.527], [-122.674, 45.525], [-122.667, 45.515]], geometryQuality: "reference", geometryDirection: "forward",
        boardAt: "Example Transfer Stop · Bay A", exitAt: "Example Museum Stop", operatorPolicy: null,
        sourceUrl: null, sourceName: "Synthetic browser fixture", geometrySourceName: "Synthetic browser fixture", geometrySourceRevision: "test-only",
        transitStops: [
          { id: "mobile-stop-a", sequence: 1, name: "Example Transfer Stop", localName: null, coordinate: [-122.678, 45.527], coordinateQuality: "verified", sourceUrl: null, sourceName: "Synthetic browser fixture", sourceRevision: "test-only", attribution: null, license: null },
          { id: "mobile-stop-b", sequence: 2, name: "Example Park Stop", localName: null, coordinate: [-122.674, 45.525], coordinateQuality: "reference", sourceUrl: null, sourceName: "Synthetic browser fixture", sourceRevision: "test-only", attribution: "Synthetic fixture", license: "test-only" },
          { id: "mobile-stop-c", sequence: 3, name: "Example Museum Stop", localName: null, coordinate: [-122.667, 45.515], coordinateQuality: "verified", sourceUrl: null, sourceName: "Synthetic browser fixture", sourceRevision: "test-only", attribution: null, license: null },
        ],
        note: "Test-only bus route.",
      },
    ]
    await new Promise<void>((resolveWrite, rejectWrite) => {
      const transaction = db.transaction("stores", "readwrite")
      transaction.objectStore("stores").put(store)
      transaction.oncomplete = () => resolveWrite()
      transaction.onerror = () => rejectWrite(transaction.error)
      transaction.onabort = () => rejectWrite(transaction.error)
    })
    db.close()
  })
  await page.reload({ waitUntil: "domcontentloaded" })
  await activate(page, page.getByRole("button", { name: "Map", exact: true }))
  await activate(page, page.getByRole("button", { name: "Trip map" }))
  const mapFrame = page.locator(".map-frame")
  const routeDetailsToggle = page.getByTestId("map-route-details-toggle")
  await expect(routeDetailsToggle).toHaveAttribute("aria-expanded", "false")
  if (testInfo.project.name === "mobile-webkit") await page.screenshot({ path: "evidence/screenshots/mobile-multimodal-route-tray-collapsed.png", fullPage: false })
  const route = page.locator(".map-route-tray .route-tray-row[data-leg-id]").first()
  await activate(page, routeDetailsToggle)
  await expect(route).toBeVisible()
  const routeStepHeadings = route.locator(".route-tray-step-heading b")
  await expect(routeStepHeadings).toHaveText(["01 Walk", "02 Transfer · Wait", "03 Bus · Ride"])
  await expect(route.locator(".route-tray-step-stops").last()).toContainText("Board Example Transfer Stop · Bay A")
  await expect(route.locator(".route-tray-step-stops").last()).toContainText("Exit Example Museum Stop")
  if (testInfo.project.name === "mobile-webkit") await page.screenshot({ path: "evidence/screenshots/mobile-multimodal-route-tray-expanded.png", fullPage: false })
  await activate(page, route)
  await expect(page.locator(".inspector")).toBeVisible()
  await activate(page, page.locator(".inspector").getByRole("button", { name: "Close" }))
  await expect(routeDetailsToggle).toHaveAttribute("aria-expanded", "true")
  await expect(route).toBeVisible()
  await activate(page, route)
  await expect(page.locator(".inspector")).toBeVisible()
  const segments = page.getByTestId("route-segment-detail")
  await expect(segments).toHaveCount(3)
  await expect(segments.nth(0).locator(".segment-title")).toContainText("Walk")
  await expect(segments.nth(0).locator(".segment-title")).not.toContainText("Walk · Walk")
  await expect(segments.nth(0).locator('[data-fact="boarding"], [data-fact="exit"]')).toHaveCount(0)
  await expect(segments.nth(1).locator(".segment-title")).toContainText("Transfer")
  await expect(segments.nth(1).locator(".segment-endpoint-flow")).toHaveAttribute("aria-label", "Wait · Example Transfer Stop")
  await expect(segments.nth(1).locator(".segment-endpoint-flow span").first()).toHaveText("At")
  await expect(segments.nth(1).locator(".segment-endpoint-flow span").last()).toHaveText("Example Transfer Stop")
  await expect(segments.nth(1).locator(".inspector-facts")).toContainText(/unknown/i)
  await expect(segments.nth(1).locator('[data-fact="boarding"], [data-fact="exit"]')).toHaveCount(0)
  await expect(segments.nth(2).locator(".segment-title")).toContainText("Bus")
  await expect(segments.nth(2).locator('[data-fact="boarding"]')).toContainText("Bay A")
  await expect(segments.nth(2).locator('[data-fact="exit"]')).toContainText("Example Museum Stop")
  await expect(segments.nth(2).getByTestId("journey-transit-stop-sequence").locator(".transit-stop-role").first()).toHaveText("BOARD")
  await expect(segments.nth(2).getByTestId("journey-transit-stop-sequence").locator(".transit-stop-role").last()).toHaveText("EXIT")
  await expect(mapFrame).toHaveAttribute("data-transit-boarding-count", "1")
  await expect(mapFrame).toHaveAttribute("data-transit-exit-count", "1")
  const showBusSegment = segments.nth(2).getByTestId("focus-segment-on-map")
  await activate(page, showBusSegment)
  await expect(mapFrame).toHaveAttribute("data-selected-segment-id", "mobile-bus-segment")
  await expect(segments.nth(2)).toHaveAttribute("data-selected-segment", "true")
  await expect(segments.nth(0)).toHaveAttribute("data-selected-segment", "false")
  await expect(showBusSegment).toHaveAttribute("aria-pressed", "true")
  const transferPoint = page.getByTestId("map-transfer-event-marker")
  await expect(transferPoint).toHaveCount(1)
  await expect(transferPoint).toHaveAttribute("data-segment-id", "mobile-transfer-wait")
  await expect(transferPoint).toHaveAttribute("data-place-id", "pdx-mobile-stop")
  await expect(transferPoint).toHaveAttribute("data-endpoint-role", "at")
  await expect(transferPoint).toHaveAttribute("title", /Transfer point · Example Transfer Stop .*Representative point.*No transfer passage line is drawn.*Wait time unknown/)
  await expect(page.getByTestId("playback-position-label")).toHaveText("09:15")
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  if (testInfo.project.name === "mobile-webkit") {
    await expect(mapFrame).toHaveAttribute("data-camera-target", "route")
    await expect(mapFrame).toHaveAttribute("data-map-idle", "true")
    const providerNote = page.locator(".map-provider-note")
    const focusPoint = page.locator(".map-focus-button")
    const intersects = (first: { x: number; y: number; width: number; height: number }, second: { x: number; y: number; width: number; height: number }) => first.x < second.x + second.width && first.x + first.width > second.x && first.y < second.y + second.height && first.y + first.height > second.y
    for (const width of [390, 375, 320]) {
      await page.setViewportSize({ width, height: 844 })
      const noteBox = await providerNote.boundingBox()
      const focusBox = await focusPoint.boundingBox()
      const transferBox = await transferPoint.boundingBox()
      expect(noteBox).not.toBeNull()
      expect(focusBox).not.toBeNull()
      expect(transferBox).not.toBeNull()
      expect(intersects(noteBox!, focusBox!)).toBe(false)
      expect(intersects(noteBox!, transferBox!)).toBe(false)
      expect(intersects(focusBox!, transferBox!), `transfer marker overlaps the map focus control at ${width}px`).toBe(false)
      if (width === 320) {
        const busEndpoints = page.locator('[data-segment-id="mobile-bus-segment"] .segment-endpoint-flow')
        await expect(busEndpoints).toHaveText(/Example Transfer Stop\s*→\s*Example Children's Museum/)
        const endpointWhiteSpace = await busEndpoints.locator("span").evaluateAll((items) => items.filter((item) => !item.hasAttribute("aria-hidden")).map((item) => getComputedStyle(item).whiteSpace))
        expect(endpointWhiteSpace).toEqual(["normal", "normal"])
        await page.screenshot({ path: "evidence/screenshots/mobile-selected-multimodal-journey-320.png", fullPage: false, animations: "disabled", timeout: 12_000 })
      }
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({ path: "evidence/screenshots/mobile-selected-multimodal-journey.png", fullPage: false, animations: "disabled", timeout: 12_000 })
    await activate(page, segments.nth(1).getByTestId("focus-segment-on-map"))
    await expect(mapFrame).toHaveAttribute("data-selected-segment-id", "mobile-transfer-wait")
    await expect(transferPoint).toHaveClass(/is-selected/)
    await expect(mapFrame).toHaveAttribute("data-map-idle", "true")
    const finalProviderBox = await page.locator(".map-provider-note").boundingBox()
    const finalFocusBox = await page.locator(".map-focus-button").boundingBox()
    const finalTransferBox = await transferPoint.boundingBox()
    const transferOverlappingPins = await page.locator(".map-place-hit").evaluateAll((markers, selectedPlaceId) => {
      const target = document.querySelector<HTMLElement>('[data-testid="map-transfer-event-marker"]')?.getBoundingClientRect()
      if (!target) return []
      return markers.flatMap((marker) => {
        const element = marker as HTMLElement
        if (element.dataset.placeId === selectedPlaceId) return []
        const bounds = element.getBoundingClientRect()
        return target.left < bounds.right && target.right > bounds.left && target.top < bounds.bottom && target.bottom > bounds.top ? [element.dataset.placeId] : []
      })
    }, "pdx-mobile-stop")
    expect(finalProviderBox).not.toBeNull()
    expect(finalFocusBox).not.toBeNull()
    expect(finalTransferBox).not.toBeNull()
    expect(intersects(finalProviderBox!, finalTransferBox!)).toBe(false)
    expect(intersects(finalFocusBox!, finalTransferBox!), JSON.stringify({ focus: finalFocusBox, transfer: finalTransferBox })).toBe(false)
    expect(transferOverlappingPins).toEqual([])
    await page.screenshot({ path: "evidence/screenshots/mobile-map-transfer-focus.png", fullPage: false, animations: "disabled", timeout: 12_000 })
  }
})

test("Today sends a place name instead of a logistics label when the destination point is unknown", async ({ page }) => {
  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const transaction = db.transaction("stores", "readwrite")
    await new Promise<void>((resolveTransaction, rejectTransaction) => {
      transaction.oncomplete = () => resolveTransaction()
      transaction.onerror = () => rejectTransaction(transaction.error)
      transaction.onabort = () => rejectTransaction(transaction.error)
      const request = transaction.objectStore("stores").get("root")
      request.onsuccess = () => {
        const store = request.result as Record<string, unknown>
        const trips = store.trips as Array<Record<string, unknown>>
        const trip = trips.find((item) => item.id === store.activeTripId)!
        const places = trip.places as Array<Record<string, unknown>>
        const destination = places.find((item) => item.id === "pdx-a")!
        destination.coordinate = null
        destination.coordinateKind = null
        destination.localName = "例の庭園"
        const scenarios = trip.scenarios as Array<Record<string, unknown>>
        const active = scenarios.find((item) => item.id === trip.activeScenarioId)!
        const days = active.days as Array<Record<string, unknown>>
        const activities = days[0].activities as Array<Record<string, unknown>>
        activities[0].title = "Collect stroller at the entrance"
        transaction.objectStore("stores").put({ ...store, id: "root" })
      }
      request.onerror = () => rejectTransaction(request.error)
    })
    db.close()
  })
  await page.reload()
  await activate(page, page.getByRole("button", { name: "Today" }))

  const directions = page.getByRole("link", { name: "Open directions" })
  await expect(directions).toBeVisible()
  const href = new URL(await directions.getAttribute("href") ?? "")
  expect(href.searchParams.get("destination")).toBe("例の庭園")
  expect(href.searchParams.get("destination")).not.toContain("Collect stroller")
})

test("mobile map itinerary sheet expands and collapses with keyboard controls", async ({ page, isMobile }) => {
  if (!isMobile) test.skip()
  await page.setViewportSize({ width: 390, height: 844 })
  const shell = page.locator(".app-shell")
  const pane = page.locator(".plan-pane")
  await activate(page, page.getByRole("button", { name: "Map", exact: true }))
  await expect(shell).toHaveAttribute("data-sheet", "compact")
  await expect(page.locator(".plan-heading p")).toBeHidden()
  expect(await page.locator(".plan-title-row h1").evaluate((element) => element.getBoundingClientRect().height)).toBeLessThan(20)
  await page.waitForTimeout(250)
  const compactHeight = await pane.evaluate((element) => element.getBoundingClientRect().height)
  const grip = page.getByRole("separator", { name: "Drag to resize itinerary sheet" })
  const bounds = await grip.boundingBox()
  if (!bounds) throw new Error("The mobile itinerary sheet grip is not visible.")
  await grip.focus()
  await grip.press("ArrowUp")
  await expect(shell).toHaveAttribute("data-sheet", "expanded")
  await expect.poll(() => pane.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThan(compactHeight + 100)
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("")
  await expect(page.locator(".day-metrics")).toBeHidden()
  await expect(page.locator(".readiness-panel")).toBeVisible()
  await expect(page.locator(".activity-card").first()).toBeInViewport({ ratio: 0.5 })
  const expandedMapControls = await page.evaluate(() => {
    const route = document.querySelector(".map-route-tray")?.getBoundingClientRect()
    const scrubber = document.querySelector(".time-scrubber")?.getBoundingClientRect()
    const disclosure = document.querySelector(".map-provider-note")?.getBoundingClientRect()
    const sheet = document.querySelector(".plan-pane")?.getBoundingClientRect()
    if (!route || !scrubber || !disclosure || !sheet) return null
    return {
      routeVisible: route.width > 0 && route.height > 0,
      scrubberVisible: scrubber.width > 0 && scrubber.height > 0,
      separatedHorizontally: route.right <= scrubber.left || scrubber.right <= route.left,
      belowDisclosure: route.top >= disclosure.bottom && scrubber.top >= disclosure.bottom,
      aboveSheet: route.bottom <= sheet.top - 8 && scrubber.bottom <= sheet.top - 8,
      withinViewport: route.left >= 0 && scrubber.left >= 0 && route.right <= window.innerWidth && scrubber.right <= window.innerWidth,
    }
  })
  expect(expandedMapControls).toEqual({ routeVisible: true, scrubberVisible: true, separatedHorizontally: true, belowDisclosure: true, aboveSheet: true, withinViewport: true })
  await expect(page.locator(".map-route-geometry-compact")).toBeVisible()
  await expect(page.locator(".map-route-geometry-compact")).toHaveText("2/2 paths mapped")
  await expect(page.locator(".scrubber-label-short")).toBeVisible()
  await expect(page.locator(".scrubber-label-short")).toHaveText("Time")
  await page.screenshot({ path: "evidence/screenshots/mobile-map-sheet-expanded.png", fullPage: false })
  await grip.focus()
  await grip.press("ArrowDown")
  await expect(shell).toHaveAttribute("data-sheet", "compact")
  await expect.poll(() => pane.evaluate((element) => element.getBoundingClientRect().height)).toBeLessThan(compactHeight + 40)
  await activate(page, page.getByRole("button", { name: "Plan", exact: true }))
  await expect(shell).toHaveAttribute("data-section", "plan")
  await expect(page.locator(".map-route-tray")).toBeHidden()
  await page.screenshot({ path: "evidence/screenshots/mobile-plan-route-tray-hidden.png", fullPage: false })
})

test("responsive itinerary sheet expands and collapses with pointer drag", async ({ page }, testInfo) => {
  if (testInfo.project.name !== "chromium") test.skip()
  await page.setViewportSize({ width: 390, height: 844 })
  const shell = page.locator(".app-shell")
  const pane = page.locator(".plan-pane")
  await activate(page, page.getByRole("button", { name: "Map", exact: true }))
  await expect(shell).toHaveAttribute("data-sheet", "compact")
  await page.waitForTimeout(220)
  const grip = page.locator(".sheet-grip")
  const gripBox = await grip.boundingBox()
  if (!gripBox) throw new Error("The responsive itinerary sheet grip is not visible.")
  const x = gripBox.x + gripBox.width / 2
  const y = gripBox.y + gripBox.height / 2
  const compactHeight = await pane.evaluate((element) => element.getBoundingClientRect().height)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y - 100, { steps: 6 })
  await page.mouse.up()
  await expect(shell).toHaveAttribute("data-sheet", "expanded")
  await expect.poll(() => pane.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThan(compactHeight + 80)
  await page.waitForTimeout(220)
  const expandedGrip = await grip.boundingBox()
  if (!expandedGrip) throw new Error("The expanded itinerary sheet grip is not visible.")
  const expandedX = expandedGrip.x + expandedGrip.width / 2
  const expandedY = expandedGrip.y + expandedGrip.height / 2
  await page.mouse.move(expandedX, expandedY)
  await page.mouse.down()
  await page.mouse.move(expandedX, expandedY + 100, { steps: 6 })
  await page.mouse.up()
  await expect(shell).toHaveAttribute("data-sheet", "compact")
  await expect.poll(() => pane.evaluate((element) => element.getBoundingClientRect().height)).toBeLessThan(compactHeight + 40)
})

test("licensed local PMTiles pack works without network requests", async ({ page, context }, testInfo) => {
  if (!["chromium", "mobile-webkit"].includes(testInfo.project.name)) test.skip()
  if (testInfo.project.name === "mobile-webkit") test.setTimeout(120_000)
  let basemapRequests = 0
  await page.route("https://tiles.openfreemap.org/**", (route) => { basemapRequests += 1; return route.abort() })
  await page.goto("/")
  await seedLegacyRegressionTrip(page)
  await expect(page.getByRole("heading", { name: "San Francisco · family trip" })).toBeVisible()
  if ((page.viewportSize()?.width ?? 1440) < 600) await activate(page, page.getByRole("button", { name: "More", exact: true }))
  else await activate(page, page.getByRole("button", { name: /Trip tools and library|Trip library actions|여행 도구 및 보관함/ }))
  await page.locator('input[name="mapPack"]').setInputFiles({ name: "synthetic-fixture.pmtiles", mimeType: "application/vnd.pmtiles", buffer: minimalRasterPack() })
  await page.locator('input[name="attribution"]').fill("Synthetic test fixture")
  await page.locator('input[name="licenseUrl"]').fill("https://example.com/test-fixture")
  const permissionCheckbox = page.locator('input[name="licensed"]')
  if (page.context().browser()?.browserType().name() === "webkit") {
    await permissionCheckbox.focus()
    await permissionCheckbox.press("Space")
  } else await permissionCheckbox.check()
  await activate(page, page.getByRole("button", { name: "Install offline map" }))
  await expect(page.getByText("Offline map stored on this device", { exact: true })).toBeVisible({ timeout: 90_000 })
  const localStatus = page.getByText("Offline regional map · route references", { exact: true })
  if (testInfo.project.name !== "mobile-webkit") await expect(localStatus).toBeVisible({ timeout: 30_000 })
  const requestsAfterInstall = basemapRequests
  await expect.poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.state ?? null), { timeout: 30_000 }).toBe("activated")
  const serviceWorkerState = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration()
    return {
      controlled: Boolean(navigator.serviceWorker.controller),
      active: registration?.active?.state ?? null,
      installing: registration?.installing?.state ?? null,
      waiting: registration?.waiting?.state ?? null,
    }
  })
  expect(serviceWorkerState.active).toBe("activated")
  if (!serviceWorkerState.controlled) {
    await page.reload()
    await expect(page.getByRole("heading", { name: "San Francisco · family trip" })).toBeVisible()
  }
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
  const currentShellCache = await fieldtripShellCacheName(page)
  const shellCacheState = await page.evaluate(async (cacheName) => {
    const manifest = await fetch("asset-manifest.json").then((response) => response.json()) as Record<string, { file?: string; css?: string[]; assets?: string[] }>
    const paths = Object.values(manifest).flatMap((entry) => [entry.file, ...(entry.css ?? []), ...(entry.assets ?? [])]).filter((path): path is string => typeof path === "string")
    const cache = await caches.open(cacheName)
    const missing = await Promise.all([...new Set(paths)].map(async (path) => await cache.match(new URL(path, location.href).href, { ignoreVary: true }) ? null : path)).then((items) => items.filter((path): path is string => path !== null))
    return missing
  }, currentShellCache)
  expect(shellCacheState).toEqual([])
  await context.setOffline(true)
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false)
  if (testInfo.project.name !== "mobile-webkit") await expect(localStatus).toBeVisible()
  expect(basemapRequests).toBe(requestsAfterInstall)
  await page.reload()
  await expect(page.getByRole("heading", { name: "San Francisco · family trip" })).toBeVisible()
  if (testInfo.project.name === "mobile-webkit") {
    await activate(page, page.getByRole("button", { name: "More", exact: true }))
    await expect(page.getByText("Offline map stored on this device", { exact: true })).toBeVisible()
  } else {
    await expect(localStatus).toBeVisible({ timeout: 30_000 })
    await activate(page, page.getByRole("button", { name: "Trip map" }))
    await expect(page.getByRole("button", { name: "Trip map" })).toHaveClass(/active/)
    await activate(page, page.locator(".date-chip:not(.all-days)").nth(4))
  await expect(page.getByTestId("map-route-geometry-status")).toHaveAttribute("aria-label", /4\/4 path segments.*4 reference/)
    await activate(page, page.locator(".route-tray-row").first())
    await expect(page.locator(".route-tray-row.active")).toHaveCount(1)
    await page.waitForTimeout(600)
  }
  if (testInfo.project.name === "chromium") {
    await page.screenshot({ path: "evidence/screenshots/offline-regional-map.png", fullPage: false })
    await page.setViewportSize({ width: 810, height: 1080 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  }
})

test("service-worker upgrade removes the previous shell cache before claiming the new shell", async ({ page }) => {
  const publicWorker = readFileSync(resolve("public/sw.js"))
  const builtManifest = readFileSync(resolve("dist/asset-manifest.json"))
  const builtWorker = readFileSync(resolve("dist/sw.js"), "utf8")
  const buildId = createHash("sha256").update(publicWorker).update(builtManifest).digest("hex").slice(0, 16)
  expect(builtWorker).toContain(`fieldtrip-shell-${buildId}`)
  expect(builtWorker).not.toContain("__FIELDTRIP_BUILD_ID__")
  await page.goto("/")
  const currentCacheName = await fieldtripShellCacheName(page)
  const upgrade = await page.evaluate(async (cacheName) => {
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
    const currentCache = await caches.open(cacheName)
    return {
      cacheNames,
      currentCacheName: cacheName,
      currentRootCached: Boolean(await currentCache.match(new URL("./", scope), { ignoreVary: true })),
      oldMarkerRemoved: !cacheNames.includes("fieldtrip-shell-v3"),
      controlled: Boolean(navigator.serviceWorker.controller),
    }
  }, currentCacheName)
  expect(upgrade.currentCacheName).toMatch(/^fieldtrip-shell-[a-f0-9]{16}$/)
  expect(upgrade.cacheNames).toContain(upgrade.currentCacheName)
  expect(upgrade.cacheNames).not.toContain("fieldtrip-shell-v3")
  expect(upgrade.currentRootCached).toBe(true)
  expect(upgrade.oldMarkerRemoved).toBe(true)
  expect(upgrade.controlled).toBe(true)
})

test("a damaged offline map can be removed without losing the trip", async ({ page }, testInfo) => {
  if (!["chromium", "mobile-webkit"].includes(testInfo.project.name)) test.skip()
  await page.route("https://tiles.openfreemap.org/**", (route) => route.abort())
  const activityCountBefore = await page.locator(".timeline-group").count()
  if ((page.viewportSize()?.width ?? 1440) < 600) await activate(page, page.getByRole("button", { name: "More", exact: true }))
  else await activate(page, page.getByRole("button", { name: /Trip tools and library|Trip library actions|여행 도구 및 보관함/ }))
  await page.locator('input[name="mapPack"]').setInputFiles({ name: "synthetic-recovery-fixture.pmtiles", mimeType: "application/vnd.pmtiles", buffer: minimalRasterPack() })
  await page.locator('input[name="attribution"]').fill("Synthetic test fixture")
  await page.locator('input[name="licenseUrl"]').fill("https://example.com/test-fixture")
  const permissionCheckbox = page.locator('input[name="licensed"]')
  if (page.context().browser()?.browserType().name() === "webkit") {
    await permissionCheckbox.focus()
    await permissionCheckbox.press("Space")
  } else await permissionCheckbox.check()
  await activate(page, page.getByRole("button", { name: "Install offline map" }))
  await expect(page.getByText("Offline map stored on this device", { exact: true })).toBeVisible({ timeout: 30_000 })

  await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    await new Promise<void>((resolveWrite, rejectWrite) => {
      const tx = db.transaction(["mapPacks", "mapChunks"], "readwrite")
      const packRequest = tx.objectStore("mapPacks").get("active")
      packRequest.onsuccess = () => {
        const pack = packRequest.result as { sha256: string }
        const chunks = tx.objectStore("mapChunks")
        const chunkRequest = chunks.get([pack.sha256, 0])
        chunkRequest.onsuccess = () => {
          const chunk = chunkRequest.result as { packHash: string; index: number; data: ArrayBuffer; sha256: string }
          const damaged = new Uint8Array(chunk.data.slice(0))
          damaged[0] ^= 0xff
          chunks.put({ ...chunk, data: damaged.buffer })
        }
      }
      tx.oncomplete = () => resolveWrite()
      tx.onerror = () => rejectWrite(tx.error)
      tx.onabort = () => rejectWrite(tx.error)
    })
    db.close()
  })

  await page.reload()
  await expect(page.getByRole("heading", { name: "Portland family weekend · test fixture" })).toBeVisible()
  const recoveryAlert = page.getByTestId("offline-map-recovery")
  await expect(recoveryAlert).toBeVisible({ timeout: 30_000 })
  await expect(recoveryAlert).toContainText("Offline map needs repair")
  await expect(page.getByTestId("offline-map-recovery-details")).toHaveCount(0)
  await expect(page.locator(".timeline-group")).toHaveCount(activityCountBefore)
  await expect.poll(async () => await page.locator(".map-status").textContent()).not.toBe("Loading map")
  if (testInfo.project.name === "chromium") await page.screenshot({ path: "evidence/screenshots/offline-map-recovery-desktop.png", fullPage: false })
  if (testInfo.project.name === "mobile-webkit") await page.screenshot({ path: "evidence/screenshots/offline-map-recovery-mobile.png", fullPage: false })

  await activate(page, recoveryAlert.getByRole("button", { name: "Repair", exact: true }))
  const recoveryDetails = page.getByTestId("offline-map-recovery-details")
  await expect(recoveryDetails).toBeVisible()
  await expect(recoveryDetails).toContainText(/\d+ KiB/)
  await expect.poll(() => recoveryDetails.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    return rect.top >= 0 && rect.bottom <= window.innerHeight
  })).toBe(true)
  if (testInfo.project.name === "chromium") await page.screenshot({ path: "evidence/screenshots/offline-map-repair-details-desktop.png", fullPage: false })
  if (testInfo.project.name === "mobile-webkit") await page.screenshot({ path: "evidence/screenshots/offline-map-repair-details-mobile.png", fullPage: false })
  await activate(page, recoveryDetails.getByRole("button", { name: "Remove damaged map", exact: true }))
  await expect(recoveryDetails).toHaveCount(0)
  await expect(page.getByText("Offline itinerary · no regional map pack", { exact: true })).toBeVisible()
  const activeTripName = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    const store = await new Promise<{ activeTripId: string; trips: Array<{ id: string; name: string }> }>((resolveStore, rejectStore) => {
      const request = db.transaction("stores", "readonly").objectStore("stores").get("root")
      request.onsuccess = () => resolveStore(request.result)
      request.onerror = () => rejectStore(request.error)
    })
    db.close()
    return store.trips.find((trip) => trip.id === store.activeTripId)?.name ?? null
  })
  expect(activeTripName).toBe("Portland family weekend · test fixture")
})

test("primary screens meet automated WCAG 2.2 AA checks", async ({ page }) => {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze()
  expect(results.violations.map((violation) => ({
    id: violation.id,
    impact: violation.impact,
    nodes: violation.nodes.map((node) => ({ target: node.target, html: node.html, summary: node.failureSummary })),
  }))).toEqual([])
})
