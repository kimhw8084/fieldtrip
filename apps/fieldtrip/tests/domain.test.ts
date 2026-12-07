import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { scheduleIssueMessage, scheduleIssueSeverityLabel } from "../src/domain/issue-copy"
import { createFirstRunStore } from "../src/domain/first-run"
import { legacyMigrationEvidence, migrateLegacyTrip, normalizeLegacyPlace } from "../src/domain/legacy-import"
import { boardingCutoffPlan, calculateDay, connectionTiming, dropFirstActivities, nextTravelCheck } from "../src/domain/schedule"
import { appStoreSchema } from "../src/domain/schema"
import { buildWalkRouteBatch } from "../src/domain/route-batch"
import { buildMapRouteFeatures, routeSegmentGeometryLabel } from "../src/domain/map-routes"
import { isOfflineMapPackSizeSupported, maxOfflineMapPackBytes, missingOfflineMapVectorLayers, offlineMapVectorSourceLayers } from "../src/domain/offline-map-limit"
import { createConditionalScenario, createScenario, diffFromBaseline, moveActivity, setActivityFixed, setActivityStatus } from "../src/domain/scenarios"
import type { Activity, DayPlan, Evidence, Scenario, Trip } from "../src/domain/model"

describe("offline map pack size limit", () => {
  it("admits the supported source archive size and enforces a 300 MiB cap", () => {
    expect(isOfflineMapPackSizeSupported(267_911_782)).toBe(true)
    expect(isOfflineMapPackSizeSupported(maxOfflineMapPackBytes)).toBe(true)
    expect(isOfflineMapPackSizeSupported(maxOfflineMapPackBytes + 1)).toBe(false)
    expect(isOfflineMapPackSizeSupported(0)).toBe(false)
    expect(isOfflineMapPackSizeSupported(Number.POSITIVE_INFINITY)).toBe(false)
  })

  it("requires every vector source layer used by the Fieldtrip map style", () => {
    expect(missingOfflineMapVectorLayers(offlineMapVectorSourceLayers)).toEqual([])
    expect(missingOfflineMapVectorLayers(["earth", "water", "roads"])).toEqual(["landcover", "landuse", "buildings", "boundaries", "places"])
  })
})

function activity(id: string, values: Partial<Activity> = {}): Activity {
  return {
    id, placeId: id, title: id, localTitle: null, kind: "place", priority: "optional", status: "planned",
    targetStart: null, targetEnd: null, targetTimeText: null, timeStatus: "unknown", durationMinutes: 30, delayMinutes: 0,
    fixed: false, fixedReason: null, openingWindow: null, dependencies: [], branchKind: "main", reason: "", notes: "",
    ...values,
  }
}

function day(activities: Activity[], legs: DayPlan["legs"] = []): DayPlan {
  return { id: "day-1", date: "2030-03-14", label: "Day 1", startTime: "08:00", endTime: "20:00", protectedWindows: [], lastDeparture: null, activities, legs }
}

function scenario(days: DayPlan[], immutable = false): Scenario {
  return { id: immutable ? "baseline" : "working", name: immutable ? "Maximum plan" : "What if?", parentScenarioId: null, createdAt: "2026-11-26T00:00:00.000Z", immutable, days, edits: [] }
}

function tripWith(scenarios: Scenario[]): Trip {
  return { id: "third-trip", name: "Portland family weekend", timezone: "America/Los_Angeles", locale: "en", archived: false, createdAt: "2026-11-26T00:00:00.000Z", baseScenarioId: scenarios[0].id, activeScenarioId: scenarios.at(-1)!.id, scenarios, places: [], bookings: [], costs: [], evidence: [] }
}

describe("legacy SF migration", () => {
  it("preserves explicit source addresses with an unknown verification state", () => {
    const place = normalizeLegacyPlace({
      place_key: "legacy-address",
      name: "Legacy venue",
      lat: 37.7,
      lon: -122.4,
      address_ja_jp: "1 Example Street, Sapporo",
    })
    expect(place).toMatchObject({ address: "1 Example Street, Sapporo" })
    expect(place.evidence).toContainEqual(expect.objectContaining({
      field: "address",
      status: "unverified",
      sourceUrl: null,
      note: expect.stringContaining("address_ja_jp"),
    }))
  })

  it("preserves the exact latest canonical source and geometry payloads with their recorded hashes", () => {
    const trip = migrateLegacyTrip()
    const files = trip.legacySource?.files ?? []
    const dataBytes = readFileSync(new URL("../src/data/legacy-sf-source.json", import.meta.url))
    const geometryBytes = readFileSync(new URL("../src/data/legacy-sf-geometry.json", import.meta.url))
    expect(createHash("sha256").update(dataBytes).digest("hex")).toBe(legacyMigrationEvidence.sourceSha256)
    expect(createHash("sha256").update(geometryBytes).digest("hex")).toBe(legacyMigrationEvidence.geometrySha256)
    expect(files.map((file) => file.file)).toEqual(["data/phase7_app_data.json", "data/route_geometry_cache.json"])
    expect(files[0].sha256).toBe(legacyMigrationEvidence.sourceSha256)
    expect(files[1].sha256).toBe(legacyMigrationEvidence.geometrySha256)
    expect(files[0].payload).toEqual(JSON.parse(dataBytes.toString("utf8")))
    expect(files[1].payload).toEqual(JSON.parse(geometryBytes.toString("utf8")))
  })

  it("maps the canonical current source without hard-coded record counts or invented access facts", () => {
    const trip = migrateLegacyTrip()
    const source = trip.legacySource?.files[0].payload as { markers: unknown[]; dates: unknown[]; timeline: unknown[]; legs: unknown[]; endpoint_anchors?: Record<string, { role?: string; privacy_classification?: string }> }
    const baseline = trip.scenarios.find((item) => item.id === trip.baseScenarioId)!
    const publicAnchors = Object.values(source.endpoint_anchors ?? {}).filter((anchor) => anchor.role === "ferry_embarkation" && anchor.privacy_classification !== "private_lodging_endpoint_redacted")
    expect(trip.places).toHaveLength(source.markers.length + publicAnchors.length)
    expect(baseline.days).toHaveLength(source.dates.length)
    expect(baseline.days.flatMap((item) => item.activities)).toHaveLength(source.timeline.length)
    expect(source.legs).toHaveLength(legacyMigrationEvidence.legCount)
    expect(trip.places.every((place) => place.coordinate === null || (place.coordinate[0] !== 0 && place.coordinate[1] !== 0))).toBe(true)
    expect(trip.places.every((place) => Object.values(place.familyAccess).every((value) => value === null))).toBe(true)
  })

  it("keeps the public Alcatraz ferry and connected walk as explicit multimodal map segments", () => {
    const trip = migrateLegacyTrip()
    const day = trip.scenarios.find((item) => item.id === trip.baseScenarioId)!.days.find((item) => item.date.endsWith("-10-05"))!
    const pier = trip.places.find((place) => place.id === "legacy-endpoint:pier-33-alcatraz-landing")!
    const outbound = day.legs.find((leg) => leg.id === "CHG232_105_01")!
    const returnAndWalk = day.legs.find((leg) => leg.id === "CHG232_105_02")!
    const ferryOut = outbound.segments[0]
    const [ferryReturn, walkingAccess] = returnAndWalk.segments
    const [dockLongitude, dockLatitude] = ferryReturn.geometry!.at(-1)!
    const [walkLongitude, walkLatitude] = walkingAccess.geometry![0]
    const longitudeGapMeters = (walkLongitude - dockLongitude) * 111_320 * Math.cos((dockLatitude * Math.PI) / 180)
    const latitudeGapMeters = (walkLatitude - dockLatitude) * 111_320
    const routeFeatures = buildMapRouteFeatures([day], null, null).features

    expect(pier).toMatchObject({ coordinate: [-122.40538, 37.80671], familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null } })
    expect(pier.evidence[0]).toMatchObject({ field: "coordinate", status: "unverified" })
    expect(outbound.fromActivityId).toBe("chg204_105_pier_depart")
    expect(outbound.toActivityId).toBe("chg204_105_alcatraz")
    expect(ferryOut).toMatchObject({ mode: "ferry", fromPlaceId: pier.id, toPlaceId: "alcatraz", geometryQuality: "schematic", durationMinutes: null })
    expect(routeSegmentGeometryLabel(ferryOut, "en")).toBe("schematic relation · not a route")
    expect(returnAndWalk.fromActivityId).toBe("chg204_105_alcatraz")
    expect(returnAndWalk.toActivityId).toBe("chg204_105_seals")
    expect([ferryReturn.mode, walkingAccess.mode]).toEqual(["ferry", "walk"])
    expect([ferryReturn.geometryQuality, walkingAccess.geometryQuality]).toEqual(["schematic", "reference"])
    expect(Math.hypot(longitudeGapMeters, latitudeGapMeters)).toBeLessThan(5)
    expect(routeFeatures.filter((feature) => feature.properties.legId === returnAndWalk.id).map((feature) => feature.properties.geometryQuality)).toEqual(["schematic", "reference"])
  })

  it("runs generic walking-route readiness against the independent migrated itinerary", () => {
    const startedAt = performance.now()
    const trip = migrateLegacyTrip()
    const scenario = trip.scenarios.find((item) => item.id === trip.activeScenarioId)
      ?? trip.scenarios.find((item) => item.id === trip.baseScenarioId)!
    const plans = scenario.days.map((day) => buildWalkRouteBatch(day, trip.places))
    const summary = {
      days: scenario.days.length,
      activities: scenario.days.reduce((count, day) => count + day.activities.length, 0),
      places: trip.places.length,
      placesWithCoordinates: trip.places.filter((place) => place.coordinate !== null).length,
      eligibleWalks: plans.reduce((count, plan) => count + plan.eligible.length, 0),
      endpointBlockers: plans.reduce((count, plan) => count + plan.blocked.filter((item) => item.reason !== "needs_review").length, 0),
      reviewBlockers: plans.reduce((count, plan) => count + plan.blocked.filter((item) => item.reason === "needs_review").length, 0),
      localImportAndReadinessMs: Math.round(performance.now() - startedAt),
    }
    console.info(`Independent real-trip readiness (counts only): ${JSON.stringify(summary)}`)
    expect(summary.days).toBeGreaterThan(0)
    expect(summary.places).toBeGreaterThan(0)
    expect(summary.eligibleWalks + summary.endpointBlockers + summary.reviewBlockers).toBeGreaterThan(0)
  })

  it("creates a schema-valid store with an immutable baseline", () => {
    const trip = migrateLegacyTrip()
    const store = { schemaVersion: 1 as const, activeTripId: trip.id, trips: [trip] }
    expect(appStoreSchema.safeParse(store).success).toBe(true)
    const baseline = store.trips[0].scenarios[0]
    expect(baseline.immutable).toBe(true)
    expect(() => setActivityStatus(baseline, baseline.days[0].activities[0].id, "skipped", "test")).toThrow(/baseline plan cannot be edited/i)

    const unsupportedVerifiedHours = structuredClone(store)
    const firstActivity = unsupportedVerifiedHours.trips[0].scenarios[0].days.flatMap((item) => item.activities)[0]
    firstActivity.openingWindow = { opens: "09:00", closes: "17:00", status: "verified" }
    expect(appStoreSchema.safeParse(unsupportedVerifiedHours).success).toBe(false)
    const sourceEvidence: Evidence = { id: "opening-source", field: "opening_hours", sourceUrl: "https://example.com/hours", sourceName: "example.com", observedAt: "2026-11-27T12:00:00.000Z", validUntil: null, status: "verified", note: "Synthetic schema fixture." }
    unsupportedVerifiedHours.trips[0].evidence.push(sourceEvidence)
    firstActivity.evidenceIds = [sourceEvidence.id]
    expect(appStoreSchema.safeParse(unsupportedVerifiedHours).success).toBe(true)

    const unsupportedAccessFact = structuredClone(store)
    const firstPlace = unsupportedAccessFact.trips[0].places[0]
    firstPlace.familyAccess.stroller = "Synthetic sourced access fixture."
    expect(appStoreSchema.safeParse(unsupportedAccessFact).success).toBe(false)
    const accessEvidence: Evidence = { id: "access-source", field: "familyAccess.stroller", sourceUrl: "https://example.com/access", sourceName: "example.com", observedAt: "2026-11-27T12:00:00.000Z", validUntil: null, status: "verified", note: "Synthetic schema fixture." }
    firstPlace.evidence.push(accessEvidence)
    unsupportedAccessFact.trips[0].evidence.push(accessEvidence)
    expect(appStoreSchema.safeParse(unsupportedAccessFact).success).toBe(true)
  })

  it("starts new installs with a neutral empty trip and no migrated family data", () => {
    const store = createFirstRunStore(new Date("2026-11-27T20:00:00.000Z"), "America/Los_Angeles")
    expect(appStoreSchema.safeParse(store).success).toBe(true)
    expect(store.activeTripId).toBe("first-run-trip")
    expect(store.trips).toHaveLength(1)
    expect(store.trips[0].name).toBe("New trip")
    expect(store.trips[0].legacySource).toBeUndefined()
    expect(store.trips[0].places).toEqual([])
    expect(store.trips[0].scenarios[0]).toMatchObject({ immutable: true, days: [{ date: "2026-11-27", activities: [], legs: [] }] })
    expect(store.trips[0].scenarios[0].days[0].date).not.toBe(migrateLegacyTrip().scenarios[0].days[0].date)
  })
})

describe("scenario re-planning", () => {
  it("branches a conditional alternative, protects fixed/core events and reconnects skipped stops as unknown", () => {
    const base = scenario([day([
      activity("anchor", { title: "Fixed anchor", fixed: true, fixedReason: "Timed entry" }),
      activity("core", { title: "Core stop", priority: "core" }),
      activity("optional", { title: "Optional stop" }),
      activity("next", { title: "Next stop" }),
    ])], true)
    const plan = { id: "weather-plan", day: "Day 1", trigger: "Heavy rain", action: "Use an indoor day", preserve: ["Timed anchor"], replacementPath: null, sourceIds: [] }
    const trip = { ...tripWith([base]), conditionalPlans: [plan] }
    expect(() => createConditionalScenario(trip, plan, ["anchor"])).toThrow(/fixed, core, and unknown-priority/i)
    expect(() => createConditionalScenario(trip, plan, ["core"])).toThrow(/fixed, core, and unknown-priority/i)

    const branch = createConditionalScenario(trip, plan, ["optional"])
    const reconnection = branch.days[0].legs.find((leg) => leg.fromActivityId === "core" && leg.toActivityId === "next")
    const diff = diffFromBaseline(trip, branch)
    expect(branch.conditionalPlanId).toBe(plan.id)
    expect(branch.parentScenarioId).toBe(base.id)
    expect(branch.days[0].activities.find((item) => item.id === "optional")?.status).toBe("skipped")
    expect(base.days[0].activities.find((item) => item.id === "optional")?.status).toBe("planned")
    expect(diff.changed.some(({ baseline: original, current }) => original.id === "optional" && current.status === "skipped")).toBe(true)
    expect(reconnection).toMatchObject({ reconnectRequired: true, geometryQuality: "unknown" })
    expect(reconnection?.segments[0]).toMatchObject({ geometry: null, durationMinutes: null, durationStatus: "unknown" })
    expect(appStoreSchema.safeParse({ schemaVersion: 1, activeTripId: trip.id, trips: [{ ...trip, scenarios: [base, branch], activeScenarioId: branch.id }] }).success).toBe(true)
  })

  it("skipping an activity removes its two old legs and marks the new connection unknown", () => {
    const activities = [activity("a"), activity("b"), activity("c")]
    const legs: DayPlan["legs"] = [
      { id: "a-b", fromActivityId: "a", toActivityId: "b", mode: "walk", label: "A to B", segments: [{ id: "ab", kind: "walk", mode: "walk", departure: null, arrival: null, durationMinutes: 5, durationStatus: "estimate", distanceKm: 0.2, geometry: [[-122.4, 37.7], [-122.39, 37.7]], geometryQuality: "reference", boardAt: null, exitAt: null, operatorPolicy: null, sourceUrl: null, sourceName: "OSM", note: "" }], geometryQuality: "reference", branchKind: "main", continuityGroup: null, reconnectRequired: false },
      { id: "b-c", fromActivityId: "b", toActivityId: "c", mode: "walk", label: "B to C", segments: [{ id: "bc", kind: "walk", mode: "walk", departure: null, arrival: null, durationMinutes: 7, durationStatus: "estimate", distanceKm: 0.3, geometry: [[-122.39, 37.7], [-122.38, 37.7]], geometryQuality: "reference", boardAt: null, exitAt: null, operatorPolicy: null, sourceUrl: null, sourceName: "OSM", note: "" }], geometryQuality: "reference", branchKind: "main", continuityGroup: null, reconnectRequired: false },
    ]
    const base = scenario([day(activities, legs)], true)
    const working = scenario([day(activities, legs)])
    const changed = setActivityStatus(working, "b", "skipped", "User removed optional stop.")
    const nextLeg = changed.days[0].legs.find((leg) => leg.fromActivityId === "a" && leg.toActivityId === "c")
    expect(changed.days[0].legs.some((leg) => leg.id === "a-b" || leg.id === "b-c")).toBe(false)
    expect(nextLeg?.reconnectRequired).toBe(true)
    expect(nextLeg?.segments[0].geometry).toBeNull()
    expect(nextLeg?.segments[0].durationMinutes).toBeNull()
    expect(calculateDay(changed.days[0]).issues.some((issue) => issue.code === "reconnect_required")).toBe(true)
    expect(base.days[0].activities[1].status).toBe("planned")
  })

  it("restoring a skipped stop does not claim the old split geometry is a current route", () => {
    const activities = [activity("a"), activity("b", { status: "skipped" }), activity("c")]
    const source = scenario([day(activities, [{ id: "a-c", fromActivityId: "a", toActivityId: "c", mode: "unknown", label: "A to C", segments: [{ id: "unknown", kind: "transfer", mode: "unknown", departure: null, arrival: null, durationMinutes: null, durationStatus: "unknown", distanceKm: null, geometry: null, geometryQuality: "unknown", boardAt: null, exitAt: null, operatorPolicy: null, sourceUrl: null, sourceName: null, note: "" }], geometryQuality: "unknown", branchKind: "main", continuityGroup: null, reconnectRequired: true }])])
    const changed = setActivityStatus(source, "b", "planned", "Restore")
    expect(changed.days[0].legs.every((leg) => leg.reconnectRequired)).toBe(true)
    expect(changed.days[0].legs.map((leg) => [leg.fromActivityId, leg.toActivityId])).toEqual([["a", "b"], ["b", "c"]])
  })

  it("reorders flexible activities and rebuilds missing adjacent route references", () => {
    const activities = [activity("a"), activity("b"), activity("c")]
    const source = scenario([day(activities, [{ id: "a-b", fromActivityId: "a", toActivityId: "b", mode: "walk", label: "A B", segments: [], geometryQuality: "reference", branchKind: "main", continuityGroup: null, reconnectRequired: false }])])
    const changed = moveActivity(source, "b", 1)
    expect(changed.days[0].activities.map((item) => item.id)).toEqual(["a", "c", "b"])
    expect(changed.days[0].legs.every((leg) => leg.reconnectRequired)).toBe(true)
  })

  it("keeps fixed events and protected rest visible as hard conflicts", () => {
    const first = activity("first", { targetStart: "08:00", durationMinutes: 60, fixed: true, timeStatus: "verified" })
    const anchor = activity("anchor", { targetStart: "08:30", fixed: true, durationMinutes: 30, timeStatus: "verified" })
    const next = activity("meal", { targetStart: "12:15", targetEnd: "12:45", durationMinutes: 60 })
    const leg = { id: "known-leg", fromActivityId: "first", toActivityId: "anchor", mode: "walk" as const, label: "Known walk", segments: [{ id: "known", kind: "walk" as const, mode: "walk" as const, departure: "09:00", arrival: "09:30", durationMinutes: 30, durationStatus: "verified" as const, distanceKm: 1, geometry: [[-122.4, 37.7], [-122.39, 37.7]] as [number, number][], geometryQuality: "verified" as const, boardAt: null, exitAt: null, operatorPolicy: null, sourceUrl: null, sourceName: null, note: "" }], geometryQuality: "verified" as const, branchKind: "main" as const, continuityGroup: null, reconnectRequired: false }
    const plan = day([first, anchor, next], [leg])
    plan.protectedWindows = [{ start: "12:00", end: "13:00", kind: "nap", label: "Protected nap" }]
    const result = calculateDay(plan)
    expect(result.issues.some((issue) => issue.code === "fixed_anchor_late")).toBe(true)
    expect(result.issues.some((issue) => issue.code === "protected_window_conflict")).toBe(true)
  })

  it("requires explicit confirmation before skipping a fixed optional activity", () => {
    const anchor = activity("anchor", { fixed: true, fixedReason: "Timed reservation", priority: "optional" })
    const working = scenario([day([anchor])])
    expect(() => setActivityStatus(working, "anchor", "skipped", "User skip")).toThrow(/fixed, core, and unknown-priority activities need a separate confirmation/i)
    const confirmed = setActivityStatus(working, "anchor", "skipped", "User confirmed skip", { allowProtectedSkip: true })
    expect(confirmed.days[0].activities[0].status).toBe("skipped")
    expect(working.days[0].activities[0].status).toBe("planned")
  })

  it("records fixed status and its reason in a working scenario while protecting the baseline", () => {
    const baseline = scenario([day([activity("shuttle")])], true)
    expect(() => setActivityFixed(baseline, "shuttle", true, "Reserved departure")).toThrow(/baseline plan cannot be edited/i)
    const working = scenario([day([activity("shuttle")])])
    expect(() => setActivityFixed(working, "shuttle", true, " ")).toThrow(/add a reason/i)
    const fixed = setActivityFixed(working, "shuttle", true, "Reserved departure")
    expect(working.days[0].activities[0].fixed).toBe(false)
    expect(fixed.days[0].activities[0]).toMatchObject({ fixed: true, fixedReason: "Reserved departure" })
    expect(fixed.edits.at(-1)).toMatchObject({ action: "fix", activityId: "shuttle", reason: "Reserved departure" })
    expect(() => setActivityStatus(fixed, "shuttle", "skipped", "Try to skip")).toThrow(/fixed, core, and unknown-priority activities/i)
    const unlocked = setActivityFixed(fixed, "shuttle", false, "")
    expect(unlocked.days[0].activities[0]).toMatchObject({ fixed: false, fixedReason: null })
  })

  it("ranks drop-first suggestions by priority, downstream impact, flexibility, and day order", () => {
    const plan = day([
      activity("core", { priority: "core", targetStart: "09:00" }),
      activity("fixed-optional", { fixed: true, targetStart: "10:00" }),
      activity("protected-rest", { priority: "recovery", kind: "rest", targetStart: "12:00" }),
      activity("unknown-time", { targetStart: null }),
      activity("prerequisite", { targetStart: "15:00" }),
      activity("late-optional", { targetStart: "16:00" }),
      activity("bonus", { branchKind: "bonus", targetStart: "10:30" }),
      activity("early-optional", { targetStart: "11:00" }),
      activity("strong", { priority: "strong", targetStart: "18:00" }),
      activity("dependent", { priority: "strong", dependencies: ["prerequisite"] }),
      activity("done", { status: "done", targetStart: "19:00" }),
      activity("skipped", { status: "skipped", targetStart: "20:00" }),
    ])

    expect(dropFirstActivities(plan).map((item) => item.id)).toEqual([
      "bonus", "late-optional", "early-optional", "unknown-time", "prerequisite", "strong", "dependent",
    ])
  })

  it("turns a sourced boarding cutoff into a planned, non-live arrival target", () => {
    const baseTransport = {
      mode: "bus" as const, fromPlaceId: "station", toPlaceId: "park", geometryQuality: "unknown" as const,
      boardAt: "North lane", exitAt: null, operatorPolicy: null, sourceUrl: null, sourceName: null, navigationUrl: null,
      boardingCutoffMinutes: 15, serviceStatus: "unverified" as const,
    }
    expect(boardingCutoffPlan(activity("ride", { placeId: null, kind: "transport", targetStart: "10:20", transport: baseTransport })))
      .toEqual({ cutoffMinutes: 15, departureTarget: "10:20", boardBy: "10:05", dayOffset: 0 })
    expect(boardingCutoffPlan(activity("early-ride", { placeId: null, kind: "transport", targetStart: "00:10", transport: { ...baseTransport, boardingCutoffMinutes: 20 } })))
      .toEqual({ cutoffMinutes: 20, departureTarget: "00:10", boardBy: "23:50", dayOffset: -1 })
    expect(boardingCutoffPlan(activity("unknown-time-ride", { placeId: null, kind: "transport", targetStart: null, transport: baseTransport })))
      .toEqual({ cutoffMinutes: 15, departureTarget: null, boardBy: null, dayOffset: null })
    expect(boardingCutoffPlan(activity("place"))).toBeNull()
  })

  it("reports missing route time as unknown rather than zero", () => {
    const result = calculateDay(day([activity("a"), activity("b")]))
    expect(result.rows[1].travelMinutes).toBeNull()
    expect(result.rows[1].timingKnown).toBe(false)
    expect(result.issues.some((issue) => issue.code === "route_unknown" && issue.severity === "unknown")).toBe(true)
    expect(result.issues.some((issue) => issue.severity === "blocking")).toBe(false)
  })

  it("flags touching planned windows as unbuffered without claiming they are impossible", () => {
    const plan = day([
      activity("from", { targetStart: "09:00", targetEnd: "10:00", timeStatus: "planned" }),
      activity("to", { targetStart: "10:00", targetEnd: "11:00", timeStatus: "planned" }),
    ])
    const result = calculateDay(plan)
    const issue = result.issues.find((item) => item.code === "planned_window_buffer_unknown")
    expect(issue).toMatchObject({ severity: "unknown", message: "1" })
    expect(scheduleIssueMessage(issue!, plan, "en")).toContain("No transfer or recovery buffer is recorded")
  })

  it("checks sourced opening hours, keeps missing evidence unknown, and handles overnight visits", () => {
    const unsourced = calculateDay(day([activity("gallery")]))
    expect(unsourced.issues.find((issue) => issue.code === "opening_hours_unknown" && issue.activityId === "gallery")?.severity).toBe("unknown")

    const verifiedHours = { opens: "09:00", closes: "17:00", status: "verified" as const }
    const outside = calculateDay(day([activity("early", { targetStart: "08:30", timeStatus: "verified", openingWindow: verifiedHours })]))
    expect(outside.issues.find((issue) => issue.code === "opening_hours_conflict" && issue.activityId === "early")?.severity).toBe("blocking")

    const inside = calculateDay(day([activity("museum", { targetStart: "10:00", timeStatus: "verified", openingWindow: verifiedHours })]))
    expect(inside.issues.some((issue) => issue.code === "opening_hours_conflict" && issue.activityId === "museum")).toBe(false)

    const expired = calculateDay(day([activity("seasonal", {
      targetStart: "10:00", timeStatus: "verified",
      openingWindow: { ...verifiedHours, validUntil: "2026-12-01" },
    })]))
    expect(expired.issues.find((issue) => issue.code === "opening_hours_stale" && issue.activityId === "seasonal")?.severity).toBe("unknown")

    const overnight = calculateDay(day([activity("night-market", {
      targetStart: "23:30", timeStatus: "verified", durationMinutes: 60,
      openingWindow: { opens: "22:00", closes: "02:00", status: "verified" },
    })]))
    expect(overnight.issues.some((issue) => issue.code === "opening_hours_conflict" && issue.activityId === "night-market")).toBe(false)

    const uncertainRoute = calculateDay(day([
      activity("first"),
      activity("late-museum", { targetStart: "10:00", timeStatus: "verified", openingWindow: verifiedHours }),
    ]))
    expect(uncertainRoute.issues.find((issue) => issue.code === "opening_check_unknown" && issue.activityId === "late-museum")?.severity).toBe("unknown")
  })

  it("reports a missing latest safe departure as unknown instead of silently omitting it", () => {
    const missing = calculateDay(day([activity("stop")]))
    expect(missing.issues.find((issue) => issue.code === "last_departure_unknown")).toMatchObject({ severity: "unknown", activityId: null })

    const plannedDay = day([activity("stop")])
    plannedDay.lastDeparture = { at: "21:00", source: "planned", label: "Return service" }
    expect(calculateDay(plannedDay).issues.find((issue) => issue.code === "last_departure_unverified"))
      .toMatchObject({ severity: "unknown", activityId: null })

    const verifiedDay = day([activity("stop")])
    verifiedDay.lastDeparture = { at: "21:00", source: "verified", label: "Return service" }
    expect(calculateDay(verifiedDay).issues.some((issue) => issue.code.startsWith("last_departure_"))).toBe(false)
  })

  it("formats readiness issues in the trip language while retaining relevant source details", () => {
    const visit = day([activity("museum", {
      title: "Museum",
      localTitle: "박물관",
      targetStart: "08:00",
      timeStatus: "verified",
      openingWindow: { opens: "09:00", closes: "17:00", status: "verified" },
    })])
    const openingIssue = calculateDay(visit).issues.find((issue) => issue.code === "opening_hours_conflict")!
    expect(scheduleIssueMessage(openingIssue, visit, "en")).toContain("Museum: Planned visit")
    expect(scheduleIssueMessage(openingIssue, visit, "ko")).toContain("박물관: 예정 방문")
    expect(scheduleIssueMessage(openingIssue, visit, "ko")).toContain("09:00–17:00")

    const departureIssue = calculateDay(day([activity("stop")])).issues.find((issue) => issue.code === "last_departure_unknown")!
    expect(scheduleIssueMessage(departureIssue, visit, "ko")).toContain("마지막 안전 출발 시각")
    const returnDay = day([activity("stop")])
    returnDay.lastDeparture = { at: "21:00", source: "planned", label: "Return service" }
    const unverifiedDeparture = calculateDay(returnDay).issues.find((issue) => issue.code === "last_departure_unverified")!
    expect(scheduleIssueMessage(unverifiedDeparture, returnDay, "en")).toContain("Return service · 21:00")
    expect(scheduleIssueSeverityLabel("blocking", "ko")).toBe("차단")
  })

  it("gives Today an explicit route-check state for unsourced transport and missing connections", () => {
    const ride = activity("ride", { placeId: null, kind: "transport", transport: { mode: "rail", fromPlaceId: "station-a", toPlaceId: "station-b", geometryQuality: "unknown", boardAt: null, exitAt: null, operatorPolicy: null, sourceUrl: null, sourceName: null, navigationUrl: null } })
    expect(nextTravelCheck(day([ride]), ride)).toBe("geometry_unknown")
    const reference = activity("reference", { placeId: null, kind: "transport", transport: { ...ride.transport!, geometryQuality: "reference" } })
    expect(nextTravelCheck(day([reference]), reference)).toBe("geometry_reference")
    const first = activity("first")
    const next = activity("next")
    expect(nextTravelCheck(day([first, next]), next)).toBe("connection_unknown")
  })

  it("derives planned route departure and arrival only when the route duration is known", () => {
    const first = activity("first", { targetStart: "09:00", durationMinutes: 30, timeStatus: "planned" })
    const second = activity("second", { targetStart: null })
    const route = { id: "first-second", fromActivityId: "first", toActivityId: "second", mode: "walk" as const, label: "First to second", segments: [{ id: "walk", kind: "walk" as const, mode: "walk" as const, departure: null, arrival: null, durationMinutes: 20, durationStatus: "estimate" as const, distanceKm: 1, geometry: null, geometryQuality: "unknown" as const, boardAt: null, exitAt: null, operatorPolicy: null, sourceUrl: null, sourceName: null, note: "Reference duration." }], geometryQuality: "unknown" as const, branchKind: "main" as const, continuityGroup: null, reconnectRequired: false }
    const plan = day([first, second], [route])
    expect(connectionTiming(plan, route)).toMatchObject({ departure: "09:30", arrival: "09:50", durationMinutes: 20, timingSource: "planned" })
    const unknownRoute = { ...route, reconnectRequired: true }
    expect(connectionTiming(plan, unknownRoute)).toMatchObject({ departure: null, arrival: null, durationMinutes: null, timingSource: "unknown" })
  })

  it("rounds fractional source minutes to a readable planned clock time", () => {
    const first = activity("first", { targetStart: "12:30", durationMinutes: 0, timeStatus: "planned" })
    const second = activity("second", { targetStart: null })
    const route = { id: "first-second", fromActivityId: "first", toActivityId: "second", mode: "walk" as const, label: "First to second", segments: [{ id: "walk", kind: "walk" as const, mode: "walk" as const, departure: null, arrival: null, durationMinutes: 7.6, durationStatus: "estimate" as const, distanceKm: 1, geometry: null, geometryQuality: "unknown" as const, boardAt: null, exitAt: null, operatorPolicy: null, sourceUrl: null, sourceName: null, note: "Reference duration." }], geometryQuality: "unknown" as const, branchKind: "main" as const, continuityGroup: null, reconnectRequired: false }
    expect(connectionTiming(day([first, second], [route]), route)).toMatchObject({ departure: "12:30", arrival: "12:38", durationMinutes: 7.6, timingSource: "planned" })
  })

  it("generalizes to a third unrelated itinerary and records baseline diffs", () => {
    const base = scenario([day([activity("museum"), activity("park")])], true)
    const trip = tripWith([base])
    const working = createScenario(trip, "Rain plan")
    const changed = setActivityStatus(working, "park", "skipped", "Rain")
    const diff = diffFromBaseline(trip, changed)
    expect(diff.changed.find((item) => item.baseline.id === "park")?.current.status).toBe("skipped")
    expect(changed.days[0].activities[0].title).toBe("museum")
  })

  it("reports added, removed, and changed route geometry in scenario comparisons", () => {
    const route = (id: string, geometryQuality: "unknown" | "reference", geometry: [number, number][] | null): DayPlan["legs"][number] => ({
      id, fromActivityId: "from", toActivityId: "to", mode: "rail", label: "Station A → Station B",
      segments: [{ id: `${id}:segment`, kind: "ride", mode: "rail", fromPlaceId: "from", toPlaceId: "to", departure: null, arrival: null, durationMinutes: null, durationStatus: "unknown", distanceKm: null, geometry, geometryQuality, boardAt: null, exitAt: null, operatorPolicy: null, sourceUrl: null, sourceName: null, note: "" }],
      geometryQuality, branchKind: "main", continuityGroup: null, reconnectRequired: false,
    })
    const activities = [activity("from"), activity("to")]
    const base = scenario([day(activities, [route("changed", "unknown", null), route("removed", "unknown", null)])], true)
    const working = scenario([day(activities, [route("changed", "reference", [[141, 43], [141.1, 43.1]]), route("added", "reference", [[141, 43], [141.1, 43.1]])])])
    const diff = diffFromBaseline(tripWith([base, working]), working)
    expect(diff.routes.changed.map(({ baseline, current }) => [baseline.leg.id, current.leg.geometryQuality])).toEqual([["changed", "reference"]])
    expect(diff.routes.added.map(({ leg }) => leg.id)).toEqual(["added"])
    expect(diff.routes.removed.map(({ leg }) => leg.id)).toEqual(["removed"])
  })
})
