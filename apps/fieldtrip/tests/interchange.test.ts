import { zipSync, strToU8 } from "fflate"
import { describe, expect, it } from "vitest"
import { attachPlaceGeoJsonSource, attachSourcePdf, attachV11ReferencePackage, importV11TripZip } from "../src/domain/fieldtrip-interchange"
import { appStoreSchema } from "../src/domain/schema"

function packageBytes(overrides: Record<string, unknown> = {}) {
  const files: Record<string, unknown> = {
    "trip.json": { schema_version: "hokkaido-interchange-1.1", title: "Fixture trip", timezone: "Asia/Tokyo", constraints: {} },
    "itinerary.json": { "2030-03-14": { date: "2030-03-14", activities: [{ id: "ride-1", mode: "jr", from_place: "station-a", to_place: "station-b", start: "09:10", end: "09:40", duration_min: 30, priority: "P0", timing_status: "planned_target", title_ko: "Sample train" }] } },
    "places.json": [
      { id: "station-a", name_ko: "Station A", name_ja: "駅A", coordinate_status: "not_sourced", coordinate: [139, 36] },
      { id: "station-b", name_ko: "Station B", name_ja: "駅B", coordinate_status: "not_sourced", coordinate: [140, 37] },
    ],
    "routes.json": [{ id: "route-1", from: "station-a", to: "station-b", mode: "jr", geometry_status: "not_verified", geometry: [[139, 36], [140, 37]] }],
    "transport.json": [{ id: "transport-1", from_place: "station-a", to_place: "station-b", mode: "jr", board: "Platform unknown" }],
    "evidence.json": [{ id: "source-1", scope: "fixture schedule", url: "https://example.com/", status: "reference" }],
    "activity_runbook.json": [{ activity_id: "ride-1", action: "fixture" }],
    "family.json": { party: { adults: 2, infant_months: 12 }, policy: [] },
    "reservations.json": [{ id: "hotel-fixture", pre_request_candidate: "Fixture hotel", status: "not_booked" }],
    ...overrides,
  }
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, value]) => [name, strToU8(JSON.stringify(value))])))
}

describe("interchange trip package import", () => {
  it("preserves unknown route and booking states without inventing map geometry", () => {
    const trip = importV11TripZip(packageBytes())
    const baseline = trip.scenarios.find((item) => item.id === trip.baseScenarioId)!
    const activity = baseline.days[0].activities[0]
    expect(activity.transport?.mode).toBe("rail")
    expect(activity.transport?.geometryQuality).toBe("unknown")
    expect(baseline.days[0].legs).toHaveLength(0)
    expect(trip.places.every((place) => place.coordinate === null)).toBe(true)
    expect(trip.bookings[0]).toMatchObject({ status: "planned", confirmationCode: null })
    expect(appStoreSchema.safeParse({ schemaVersion: 1, activeTripId: trip.id, trips: [trip] }).success).toBe(true)
  })

  it("keeps source addresses and multilingual place references attached through route matching", () => {
    const trip = importV11TripZip(packageBytes({
      "itinerary.json": { "2030-03-14": { date: "2030-03-14", activities: [
        { id: "start", mode: "stay", from_place: "1 Example Street", to_place: "1 Example Street", title_ko: "Origin" },
        { id: "end", mode: "stay", from_place: "Terminal B", to_place: "Terminal B", title_ko: "Destination" },
      ] } },
      "places.json": [
        { id: "station-a", name_ko: "Station A", name_ja: "駅A", address_ja_jp: "1 Example Street", coordinate_status: "not_sourced" },
        { id: "station-b", name_ko: "Station B", name_ja: "駅B", aliases: ["Terminal B"], coordinate_status: "not_sourced" },
      ],
      "routes.json": [{ id: "address-route", from_place: "1 Example Street", to_place: "Terminal B", mode: "jr", geometry_status: "not_measured" }],
      "place_guides.json": [{ place_id: "station-a", address_en: "1 Example Street", source_ids: ["address-source"] }],
      "evidence.json": [{ id: "address-source", scope: "Fixture address", url: "https://example.com/address", status: "reference" }],
    }))

    expect(trip.places.find((place) => place.id === "station-a")).toMatchObject({ address: "1 Example Street" })
    expect(trip.places.find((place) => place.id === "station-a")?.evidence.map((item) => item.id)).toContain("address-source")
    expect(trip.places.find((place) => place.id === "station-a")?.evidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: "address", status: "unverified", observedAt: null, note: expect.stringContaining("address_ja_jp") }),
    ]))
    expect(trip.scenarios[0].days[0].legs[0]).toMatchObject({
      fromActivityId: "start", toActivityId: "end", mode: "rail",
      segments: [{ fromPlaceId: "station-a", toPlaceId: "station-b", geometry: null, geometryQuality: "unknown" }],
    })
  })

  it("labels route legs with geographic endpoints and carries source route timing", () => {
    const trip = importV11TripZip(packageBytes({
      "itinerary.json": { "2030-03-14": { date: "2030-03-14", activities: [
        { id: "start-1", mode: "stay", from_place: "station-a", to_place: "station-a", start: "09:00", end: "09:10", title_ko: "Prepare to leave" },
        { id: "ride-1", mode: "jr", from_place: "station-a", to_place: "station-b", start: "09:10", end: "09:40", duration_min: 30, priority: "P0", timing_status: "planned_target", title_ko: "Train ride" },
        { id: "stop-1", mode: "stay", from_place: "station-b", to_place: "station-b", start: "09:40", end: "10:00", title_ko: "Arrive and rest" },
      ] } },
      "routes.json": [{ id: "ride-1", from: "station-a", to: "station-b", mode: "jr", geometry_status: "not_measured" }],
      "transport.json": [{ id: "transport-1", from_place: "station-a", to_place: "station-b", mode: "jr", board: "Platform 3", exit: "North exit", notes: "Reserve seats before departure." }],
    }))
    const [leg] = trip.scenarios[0].days[0].legs
    expect(leg.label).toBe("Station A → Station B")
    expect(leg.segments[0]).toMatchObject({
      fromPlaceId: "station-a", toPlaceId: "station-b", departure: "09:10", arrival: "09:40",
      durationMinutes: 30, durationStatus: "planned", boardAt: "Platform 3", exitAt: "North exit",
      operatorPolicy: "Reserve seats before departure.", geometry: null, geometryQuality: "unknown",
    })
  })

  it("imports sublegs and source timetable references without presenting them as live or mapped routes", () => {
    const trip = importV11TripZip(packageBytes({
      "itinerary.json": { "2030-03-14": { date: "2030-03-14", activities: [
        { id: "ride-1", mode: "jr", from_place: "station-a", to_place: "station-b", start: "09:10", end: "09:40", duration_min: 30, priority: "P0", timing_status: "planned_target", title_ko: "Sample train" },
        { id: "stop-2", mode: "stay", from_place: "station-b", to_place: "station-b", start: "10:00", duration_min: 45, priority: "P2", timing_status: "planned_target", title_ko: "Sample stop", sublegs: [
          { mode: "walk", from_place: "station-b", to_place: "station-b", duration_min: 5 },
          { mode: "wait", from_place: "station-b", to_place: "station-b", duration_min: null },
          { mode: "future-mode", from_place: "station-b", to_place: "station-b", duration_min: null },
        ] },
      ] } },
      "transport.json": [{ id: "transport-1", from_place: "station-a", to_place: "station-b", mode: "jr", board: "Platform unknown", exit: "Exit unknown", departures: ["08:15", "09:15"], arrivals: ["08:45"], boarding_cutoff_min: 12, status: "prior timetable" }],
    }))
    const [ride, stop] = trip.scenarios[0].days[0].activities
    expect(ride.transport).toMatchObject({
      mode: "rail", geometryQuality: "unknown", boardAt: "Platform unknown", exitAt: "Exit unknown",
      departureOptions: ["08:15", "09:15"], arrivalOptions: ["08:45"], boardingCutoffMinutes: 12, serviceStatus: "stale",
    })
    expect(stop.kind).toBe("place")
    expect(stop.segments).toMatchObject([
      { kind: "walk", mode: "walk", fromPlaceId: "station-b", toPlaceId: "station-b", durationMinutes: 5, durationStatus: "planned", geometry: null, geometryQuality: "unknown" },
      { kind: "wait", mode: "unknown", durationMinutes: null, durationStatus: "unknown", geometry: null, geometryQuality: "unknown" },
      { kind: "unknown", mode: "unknown", durationMinutes: null, durationStatus: "unknown", geometry: null, geometryQuality: "unknown" },
    ])
    expect(appStoreSchema.safeParse({ schemaVersion: 1, activeTripId: trip.id, trips: [trip] }).success).toBe(true)
  })

  it("retains an explicit unverified operator status", () => {
    const trip = importV11TripZip(packageBytes({
      "transport.json": [{ id: "transport-1", from_place: "station-a", to_place: "station-b", mode: "jr", status: "unverified" }],
    }))
    expect(trip.scenarios[0].days[0].activities[0].transport).toMatchObject({
      sourceName: "route-1",
      serviceStatus: "unverified",
    })
  })

  it("matches route references in the later place-keyed interchange shape", () => {
    const trip = importV11TripZip(packageBytes({
      "routes.json": [{ id: "route-later", from_place: "station-a", to_place: "station-b", mode: "jr", geometry_status: "not_measured", path: "source reference only" }],
    }))
    const ride = trip.scenarios[0].days[0].activities[0]
    expect(ride.transport).toMatchObject({ sourceName: "route-later", mode: "rail", geometryQuality: "unknown" })
    expect(ride.transport?.sourceUrl).toBeNull()
    expect(trip.scenarios[0].days[0].legs).toHaveLength(0)
  })

  it("connects sourced route rows to matching itinerary stops while keeping unverified geometry and timing unknown", () => {
    const trip = importV11TripZip(packageBytes({
      "itinerary.json": { "2030-03-14": { date: "2030-03-14", activities: [
        { id: "stop-a", mode: "stay", from_place: "station-a", to_place: "station-a", start: "09:00", duration_min: 20, priority: "P1", timing_status: "planned_target", title_ko: "Origin" },
        { id: "stop-b", mode: "stay", from_place: "station-b", to_place: "station-b", start: "10:00", duration_min: 20, priority: "P1", timing_status: "planned_target", title_ko: "Destination" },
      ] } },
    }))
    const [leg] = trip.scenarios[0].days[0].legs
    expect(leg).toMatchObject({ fromActivityId: "stop-a", toActivityId: "stop-b", mode: "rail", geometryQuality: "unknown", reconnectRequired: false })
    expect(leg.segments[0]).toMatchObject({
      kind: "ride", mode: "rail", fromPlaceId: "station-a", toPlaceId: "station-b",
      departure: null, arrival: null, durationMinutes: null, distanceKm: null,
      geometry: null, geometryQuality: "unknown", sourceUrl: null,
    })
    expect(appStoreSchema.safeParse({ schemaVersion: 1, activeTripId: trip.id, trips: [trip] }).success).toBe(true)
  })

  it("draws provenance-backed reference geometry without promoting its evidence to verified", () => {
    const geometry: [number, number][] = [[139, 36], [139.01, 36.01], [139.02, 36.01]]
    const trip = importV11TripZip(packageBytes({
      "itinerary.json": { "2030-03-14": { date: "2030-03-14", activities: [
        { id: "stop-a", mode: "stay", from_place: "station-a", to_place: "station-a", start: "09:00", duration_min: 20, priority: "P1", timing_status: "planned_target", title_ko: "Origin" },
        { id: "stop-b", mode: "stay", from_place: "station-b", to_place: "station-b", start: "10:00", duration_min: 20, priority: "P1", timing_status: "planned_target", title_ko: "Destination" },
      ] } },
      "routes.json": [{ id: "reference-route", from_place: "station-a", to_place: "station-b", mode: "walk", geometry_status: "reference", geometry, distance_km: 2.4, source_ids: ["route-source"] }],
      "evidence.json": [{ id: "route-source", scope: "OpenStreetMap route reference", url: "https://www.openstreetmap.org/copyright", status: "reference" }],
    }))
    const [leg] = trip.scenarios[0].days[0].legs
    const [segment] = leg.segments

    expect(leg.geometryQuality).toBe("reference")
    expect(segment).toMatchObject({ geometry, geometryQuality: "reference", distanceKm: 2.4, durationMinutes: null, sourceUrl: "https://www.openstreetmap.org/copyright" })
    expect(trip.evidence.find((item) => item.id === "route-source")?.status).toBe("unverified")
    expect(appStoreSchema.safeParse({ schemaVersion: 1, activeTripId: trip.id, trips: [trip] }).success).toBe(true)
  })

  it("imports only explicitly sourced object coordinates and excludes candidate or legacy centroids", () => {
    const trip = importV11TripZip(packageBytes({
      "places.json": [
        { id: "representative", name_ko: "Representative", coordinate_status: "sourced_representative_point", coordinate: { lon: 139, lat: 35 } },
        { id: "facility", name_ko: "Facility", coordinate_status: "sourced_facility_proxy", coordinate: { lon: 140, lat: 36 } },
        { id: "legacy", name_ko: "Legacy", coordinate_status: "legacy_unverified_centroid", coordinate: { lon: 141, lat: 37 } },
        { id: "candidate", name_ko: "Candidate", coordinate_status: "sourced_candidate_only", coordinate: { lon: 142, lat: 38 } },
        { id: "invalid", name_ko: "Invalid", coordinate_status: "sourced_representative_point", coordinate: { lon: 181, lat: 39 } },
      ],
    }))
    expect(trip.places.filter((place) => place.coordinate).map((place) => place.id)).toEqual(["representative", "facility"])
    expect(trip.places.filter((place) => place.coordinate).map((place) => place.coordinateKind)).toEqual(["representative_point", "facility_proxy"])
    expect(trip.places.filter((place) => place.coordinate).every((place) => place.evidence.find((item) => item.field === "coordinate")?.note.includes("not a confirmed venue entrance"))).toBe(true)
    expect(appStoreSchema.safeParse({ schemaVersion: 1, activeTripId: trip.id, trips: [trip] }).success).toBe(true)
  })

  it("retains source GeoJSON for review without promoting candidate points to the active map", () => {
    const geojson = {
      type: "FeatureCollection",
      attribution: "Fixture attribution",
      features: [{ type: "Feature", geometry: { type: "Point", coordinates: [139, 35] }, properties: { status: "sourced_candidate_only" } }],
    }
    const trip = importV11TripZip(packageBytes({
      "places.json": [{ id: "candidate", name_ko: "Candidate", coordinate_status: "sourced_candidate_only", coordinate: [139, 35] }],
      "places.geojson": geojson,
    }))
    const sourceMap = trip.legacySource?.files.find((file) => file.file === "places.geojson")
    expect(sourceMap?.payload).toEqual(geojson)
    expect(sourceMap?.sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(trip.places[0].coordinate).toBeNull()
    expect(appStoreSchema.safeParse({ schemaVersion: 1, activeTripId: trip.id, trips: [trip] }).success).toBe(true)
  })

  it("exposes reservation URLs and planning details without implying a confirmed booking", () => {
    const trip = importV11TripZip(packageBytes({
      "reservations.json": [{ id: "stay-option", pre_request_candidate: "Fixture stay", status: "not_booked", url: "https://booking.example/stay", alternative_url: "http://unsafe.example/stay", required: "Ask about a crib.", deadline: "2027-01-01", target_sales_open: "2026-12-01", quote_ids: ["hotel-q1"] }],
    }))
    expect(trip.bookings[0]).toMatchObject({
      status: "planned", sourceUrl: "https://booking.example/stay", alternativeUrl: null, confirmationCode: null,
      privateNotes: expect.stringContaining("Ask about a crib."),
    })
    expect(trip.bookings[0].privateNotes).toContain("Deadline: 2027-01-01.")
    expect(trip.bookings[0].privateNotes).toContain("Target sales open: 2026-12-01.")
    expect(trip.bookings[0].privateNotes).toContain("Quote references: hotel-q1.")
    expect(appStoreSchema.safeParse({ schemaVersion: 1, activeTripId: trip.id, trips: [trip] }).success).toBe(true)
  })

  it("attaches a validated package as source-only material and deduplicates repeat attaches", () => {
    const trip = importV11TripZip(packageBytes())
    const baseScenario = trip.scenarios[0]
    const booking = trip.bookings[0]
    const candidateGeojson = { type: "FeatureCollection", features: [{ type: "Feature", geometry: { type: "Point", coordinates: [139, 36] }, properties: {} }] }
    const referencePackage = packageBytes({ "places.geojson": candidateGeojson })

    const first = attachV11ReferencePackage(trip, referencePackage, "research.zip", "2026-11-28T12:00:00.000Z")
    expect(first).toMatchObject({ addedFiles: 1, skippedFiles: 9, alreadyAttached: false })
    expect(first.trip.id).toBe(trip.id)
    expect(first.trip.scenarios).toBe(trip.scenarios)
    expect(first.trip.places).toBe(trip.places)
    expect(first.trip.bookings).toBe(trip.bookings)
    expect(first.trip.scenarios[0]).toBe(baseScenario)
    expect(first.trip.bookings[0]).toBe(booking)
    expect(first.trip.sourceBundles?.[0]).toMatchObject({ label: "research.zip", importedAt: "2026-11-28T12:00:00.000Z" })
    expect(first.trip.sourceBundles?.[0].files[0].payload).toEqual(candidateGeojson)
    expect(appStoreSchema.safeParse({ schemaVersion: 1, activeTripId: trip.id, trips: [first.trip] }).success).toBe(true)

    const repeated = attachV11ReferencePackage(first.trip, referencePackage, "research.zip")
    expect(repeated).toMatchObject({ addedFiles: 0, alreadyAttached: true })
    expect(repeated.trip.sourceBundles).toHaveLength(1)
  })

  it("attaches a compact source-reference slice without merging actions or route checks", () => {
    const trip = importV11TripZip(packageBytes())
    const baseline = trip.scenarios[0]
    const files = {
      "README_V16_71.md": strToU8("Execution release reference; source-only."),
      "V16_71_SOURCE_MANIFEST.json": strToU8(JSON.stringify({ originalArchiveSha256: "a".repeat(64) })),
      "booking_action71.csv": strToU8("slot_id,target,state\naction-1,Sample booking,NOT_SENT_NOT_CONFIRMED"),
      "route_query_queue71.csv": strToU8("day,row,activity,planned_mode,origin,destination,v1671_fact,v1671_source,v1671_scope,v1671_geometry,v1671_travel_date\n1,1,Sample ride,rail,Station A,Station B,Unknown,source-1,Reference only,NO,"),
      "route_endpoints69.csv": strToU8("id,origin,destination,origin_lat,origin_lon,dest_lat,dest_lon,quality,origin_source,destination_source\nroute-1,Station A,Station B,45,141,46,142,Candidate only,source-a,source-b"),
    }
    const reference = zipSync(files)

    const attached = attachV11ReferencePackage(trip, reference, "review slice.zip", "2030-01-10T12:00:00.000Z")
    expect(attached).toMatchObject({ addedFiles: 5, skippedFiles: 0, alreadyAttached: false })
    expect(attached.trip.scenarios[0]).toBe(baseline)
    expect(attached.trip.places).toBe(trip.places)
    expect(attached.trip.bookings).toBe(trip.bookings)
    expect(attached.trip.sourceBundles?.[0]?.files.map((file) => file.file).sort()).toEqual([
      "README_V16_71.md", "V16_71_SOURCE_MANIFEST.json", "booking_action71.csv", "route_endpoints69.csv", "route_query_queue71.csv",
    ])
    expect(appStoreSchema.safeParse({ schemaVersion: 1, activeTripId: trip.id, trips: [attached.trip] }).success).toBe(true)
  })

  it("attaches a bounded GeoJSON place source without modifying itinerary data", () => {
    const trip = importV11TripZip(packageBytes())
    const baseline = trip.scenarios[0]
    const places = trip.places
    const source = new TextEncoder().encode(JSON.stringify({
      type: "FeatureCollection",
      features: [{ type: "Feature", geometry: { type: "Point", coordinates: [139, 36] }, properties: { name: "Station A", source: "https://official.example/station" } }],
    }))
    const attached = attachPlaceGeoJsonSource(trip, source, "place-points.geojson", "2030-01-10T12:00:00.000Z")
    expect(attached).toMatchObject({ addedFiles: 1, skippedFiles: 0, alreadyAttached: false })
    expect(attached.trip.scenarios[0]).toBe(baseline)
    expect(attached.trip.places).toBe(places)
    expect(attached.trip.sourceBundles?.[0]?.files[0]).toMatchObject({ file: "place-points.geojson", payload: { type: "FeatureCollection" } })
    expect(appStoreSchema.safeParse({ schemaVersion: 1, activeTripId: attached.trip.id, trips: [attached.trip] }).success).toBe(true)
    expect(attachPlaceGeoJsonSource(attached.trip, source, "place-points.geojson").alreadyAttached).toBe(true)
    expect(() => attachPlaceGeoJsonSource(trip, new TextEncoder().encode("{}"), "invalid.geojson")).toThrow(/FeatureCollection/)
  })

  it("keeps point GeoJSON from a reference ZIP even when its filename is not trip-specific", () => {
    const trip = importV11TripZip(packageBytes())
    const pointSource = { type: "FeatureCollection", features: [{ type: "Feature", geometry: { type: "Point", coordinates: [139, 36] }, properties: { name: "Reference point" } }] }
    const reference = zipSync({ "points.geojson": strToU8(JSON.stringify(pointSource)) })
    const attached = attachV11ReferencePackage(trip, reference, "generic points.zip")
    expect(attached.addedFiles).toBe(1)
    expect(attached.trip.sourceBundles?.[0]?.files[0]?.file).toBe("points.geojson")
  })

  it("attaches a valid PDF privately without changing the trip plan and deduplicates it", () => {
    const trip = importV11TripZip(packageBytes())
    const baseline = trip.scenarios.find((item) => item.id === trip.baseScenarioId)!
    const pdf = new TextEncoder().encode("%PDF-1.7\nSynthetic source document\n%%EOF")
    const attached = attachSourcePdf(trip, pdf, "routebook.pdf", "2030-01-10T12:00:00.000Z")

    expect(attached).toMatchObject({ addedFiles: 1, skippedFiles: 0, alreadyAttached: false })
    expect(attached.trip.scenarios[0]).toBe(baseline)
    expect(attached.trip.places).toBe(trip.places)
    expect(attached.trip.bookings).toBe(trip.bookings)
    expect(attached.trip.sourceBundles?.[0]).toMatchObject({ label: "routebook.pdf", importedAt: "2030-01-10T12:00:00.000Z" })
    expect(attached.trip.sourceBundles?.[0]?.files[0]).toMatchObject({ file: "routebook.pdf", mimeType: "application/pdf" })
    expect(atob(String(attached.trip.sourceBundles?.[0]?.files[0].payload))).toBe(new TextDecoder().decode(pdf))
    expect(appStoreSchema.safeParse({ schemaVersion: 1, activeTripId: trip.id, trips: [attached.trip] }).success).toBe(true)

    const duplicate = attachSourcePdf(attached.trip, pdf, "routebook.pdf")
    expect(duplicate).toMatchObject({ addedFiles: 0, skippedFiles: 1, alreadyAttached: true })
    expect(duplicate.trip.sourceBundles).toHaveLength(1)
  })

  it("rejects a file that does not have a PDF signature", () => {
    const trip = importV11TripZip(packageBytes())
    expect(() => attachSourcePdf(trip, new TextEncoder().encode("not a PDF"), "routebook.pdf")).toThrow(/valid PDF/i)
  })

  it("rejects packages with an unsupported interchange version", () => {
    expect(() => importV11TripZip(packageBytes({ "trip.json": { schema_version: "future-version" } }))).toThrow(/unsupported trip package version/i)
  })

  it("rejects packages without a valid time zone instead of assuming one", () => {
    expect(() => importV11TripZip(packageBytes({ "trip.json": { schema_version: "hokkaido-interchange-1.1", title: "Fixture trip" } }))).toThrow(/valid time zone/i)
  })

  it("rejects packages missing required source documents", () => {
    const files: Record<string, unknown> = {
      "trip.json": { schema_version: "hokkaido-interchange-1.1" },
      "itinerary.json": {}, "places.json": [], "routes.json": [], "transport.json": [], "evidence.json": [], "activity_runbook.json": [],
    }
    expect(() => importV11TripZip(zipSync(Object.fromEntries(Object.entries(files).map(([name, value]) => [name, strToU8(JSON.stringify(value))]))))).toThrow(/missing required files/i)
  })
})
