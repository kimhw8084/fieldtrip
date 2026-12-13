import { describe, expect, it } from "vitest"
import { migrateLegacyTrip } from "../src/domain/legacy-import"
import { buildPlaceResolutionJobs } from "../src/domain/place-resolution"
import type { Activity, DayPlan, Place, RouteLeg } from "../src/domain/model"
import { importMarkdownItinerary } from "../src/domain/markdown-import"
import { buildWalkRouteBatch, isWalkRouteWorkItemCurrent, makeWalkReferenceSegment, replaceUnresolvedWalkGeometry, replaceUnresolvedWalkSegmentGeometry, routeLegPlaceEndpoints } from "../src/domain/route-batch"

function place(id: string, coordinate: Place["coordinate"]): Place {
  return {
    id, name: id, localName: null, coordinate, coordinateKind: "representative_point", address: null,
    sourceUrl: null, evidence: [],
    familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null },
    photoIds: [],
  }
}

function activity(id: string, placeId: string | null, status: Activity["status"] = "planned"): Activity {
  return {
    id, placeId, title: id, localTitle: null, kind: "place", priority: "optional", status,
    targetStart: null, targetEnd: null, targetTimeText: null, timeStatus: "unknown", durationMinutes: null,
    delayMinutes: 0, fixed: false, fixedReason: null, openingWindow: null, dependencies: [],
    branchKind: "main", reason: "", notes: "",
  }
}

function reconnect(fromActivityId: string, toActivityId: string, id = "gap"): RouteLeg {
  return {
    id, fromActivityId, toActivityId, mode: "unknown", label: "Unknown connection",
    segments: [{
      id: `${id}:unknown`, kind: "transfer", mode: "unknown", departure: null, arrival: null,
      durationMinutes: null, durationStatus: "unknown", distanceKm: null, geometry: null,
      geometryQuality: "unknown", boardAt: null, exitAt: null, operatorPolicy: null,
      sourceUrl: null, sourceName: null, note: "Route evidence required.",
    }],
    geometryQuality: "unknown", branchKind: "main", continuityGroup: null, reconnectRequired: true,
  }
}

function fixtureDay(legs: RouteLeg[]): DayPlan {
  return {
    id: "day-1", date: "2030-01-01", label: "Day 1", startTime: null, endTime: null,
    protectedWindows: [], lastDeparture: null,
    activities: [activity("a", "place-a"), activity("b", "place-b"), activity("c", null), activity("d", null)],
    legs,
  }
}

describe("walking route batch planner", () => {
  it("measures an independent imported trip without Hokkaido-specific assumptions", () => {
    const trip = migrateLegacyTrip()
    const baseline = trip.scenarios.find((item) => item.id === trip.baseScenarioId)!
    const walkingLegs = baseline.days.flatMap((day) => day.legs.filter((leg) => leg.mode === "walk"))
    const readyRoutes = baseline.days.flatMap((day) => buildWalkRouteBatch(day, trip.places).eligible)
    const routeGeometryCount = walkingLegs.filter((leg) => leg.segments.some((segment) => segment.geometry?.length && segment.geometry.length > 1)).length
    const coordinateCount = trip.places.filter((place) => place.coordinate && Number.isFinite(place.coordinate[0]) && Number.isFinite(place.coordinate[1])).length
    const placeJobs = buildPlaceResolutionJobs(trip.places)

    expect({ days: baseline.days.length, activities: baseline.days.reduce((sum, day) => sum + day.activities.length, 0), places: trip.places.length, coordinates: coordinateCount })
      .toEqual({ days: 11, activities: 93, places: 40, coordinates: 40 })
    expect({ walkingLegs: walkingLegs.length, walkingRouteGeometry: routeGeometryCount, eligibleWalkingRouteJobs: readyRoutes.length, unresolvedPlaceResolutionJobs: placeJobs.length })
      .toEqual({ walkingLegs: 14, walkingRouteGeometry: 13, eligibleWalkingRouteJobs: 1, unresolvedPlaceResolutionJobs: 0 })
    expect(readyRoutes.every((route) => trip.places.some((place) => place.id === route.fromPlaceId && place.coordinate?.[0] === route.fromCoordinate[0])
      && trip.places.some((place) => place.id === route.toPlaceId && place.coordinate?.[0] === route.toCoordinate[0]))).toBe(true)
  })

  it("keeps endpoint direction and lists only reconnectable walking gaps", () => {
    const plan = buildWalkRouteBatch(fixtureDay([reconnect("a", "b")]), [
      place("place-a", [-122.6, 45.5]),
      place("place-b", [-122.7, 45.6]),
    ])

    expect(plan.blocked).toEqual([])
    expect(plan.eligible).toHaveLength(1)
    expect(plan.eligible[0]).toMatchObject({
      legId: "gap", fromActivityId: "a", toActivityId: "b", fromPlaceId: "place-a", toPlaceId: "place-b",
      fromCoordinate: [-122.6, 45.5], toCoordinate: [-122.7, 45.6],
    })
    expect(plan.eligible[0].fromCoordinateRevision).toContain("-122.6")
    expect(plan.eligible[0].legRevision).toContain('"mode":"unknown"')
  })

  it("does not replace an already sourced segment when its enclosing leg summary is unknown", () => {
    const leg = reconnect("a", "b", "existing-reference")
    leg.mode = "walk"
    leg.reconnectRequired = true
    leg.geometryQuality = "unknown"
    leg.segments = [{
      ...leg.segments[0],
      kind: "walk",
      mode: "walk",
      fromPlaceId: "place-a",
      toPlaceId: "place-b",
      geometry: [[-122.6, 45.5], [-122.65, 45.55], [-122.7, 45.6]],
      geometryQuality: "reference",
      geometryDirection: "forward",
      geometrySourceUrl: "https://www.openstreetmap.org/relation/123",
      geometrySourceName: "Sourced transit route relation",
    }]
    const plan = buildWalkRouteBatch(fixtureDay([leg]), [
      place("place-a", [-122.6, 45.5]),
      place("place-b", [-122.7, 45.6]),
    ])

    expect(plan.eligible).toEqual([])
    expect(plan.blocked).toEqual([])
  })

  it("prefers explicit segment endpoints over activity place links", () => {
    const leg = reconnect("a", "b")
    leg.segments[0].fromPlaceId = "platform"
    leg.segments[0].toPlaceId = "entrance"
    const day = fixtureDay([leg])
    const plan = buildWalkRouteBatch(day, [
      place("place-a", [-122.6, 45.5]), place("place-b", [-122.7, 45.6]),
      place("platform", [-122.61, 45.51]), place("entrance", [-122.71, 45.61]),
    ])
    expect(plan.eligible[0]).toMatchObject({
      fromPlaceId: "platform", toPlaceId: "entrance",
      fromCoordinate: [-122.61, 45.51], toCoordinate: [-122.71, 45.61],
    })
  })

  it("routes an unresolved walking segment inside a mixed transit leg using only its explicit endpoints", () => {
    const leg = reconnect("a", "b", "metro-journey")
    leg.mode = "metro"
    leg.reconnectRequired = false
    leg.segments = [
      { ...leg.segments[0], id: "station-walk", kind: "walk", mode: "walk", fromPlaceId: "walk-origin", toPlaceId: "walk-destination" },
      { ...leg.segments[0], id: "metro-ride", kind: "ride", mode: "metro", fromPlaceId: "platform", toPlaceId: "exit", geometry: [[-122.6, 45.5], [-122.7, 45.6]], geometryQuality: "reference" },
    ]
    const plan = buildWalkRouteBatch(fixtureDay([leg]), [
      place("place-a", [-122.6, 45.5]), place("place-b", [-122.7, 45.6]),
      place("walk-origin", [-122.61, 45.51]), place("walk-destination", [-122.62, 45.52]),
    ])

    expect(plan.blocked).toEqual([])
    expect(plan.eligible).toHaveLength(1)
    expect(plan.eligible[0]).toMatchObject({
      workItemId: "leg-segment:metro-journey:station-walk",
      target: { kind: "leg-segment", legId: "metro-journey", segmentId: "station-walk" },
      fromPlaceId: "walk-origin", toPlaceId: "walk-destination",
      fromCoordinate: [-122.61, 45.51], toCoordinate: [-122.62, 45.52],
    })
  })

  it("does not infer missing multimodal segment endpoints from surrounding activities", () => {
    const leg = reconnect("a", "b", "bus-journey")
    leg.mode = "bus"
    leg.segments = [{ ...leg.segments[0], id: "bus-stop-walk", kind: "walk", mode: "walk", fromPlaceId: null, toPlaceId: "place-b" }]
    const plan = buildWalkRouteBatch(fixtureDay([leg]), [
      place("place-a", [-122.6, 45.5]), place("place-b", [-122.7, 45.6]),
    ])

    expect(plan.eligible).toEqual([])
    expect(plan.blocked).toEqual([{ legId: "leg-segment:bus-journey:bus-stop-walk", reason: "missing_origin" }])
  })

  it("batches imported activity-level walking segments after their endpoints are resolved", () => {
    const imported = importMarkdownItinerary(
      "# City walk\n\n## 3/10 Park day\n|Time|Mode|Activity|\n|---|---|---|\n|09:00–09:20|walk|Station entrance → Garden gate|\n|10:00–10:30|rail|Garden gate → Central Station|",
      { name: "City walk", firstDate: "2030-03-10", timezone: "Asia/Tokyo", fileName: "city-walk.md" },
    )
    const importedDay = imported.scenarios[0].days[0]
    const unresolved = buildWalkRouteBatch(importedDay, imported.places)
    expect(unresolved.eligible).toEqual([])
    expect(unresolved.blocked).toEqual([{ legId: "activity-segment:md-activity-1:md-activity-1:source-mode", reason: "missing_origin" }])
    expect(imported.places.every((item) => item.coordinate === null && item.address === null)).toBe(true)

    const resolvedPlaces = imported.places.map((item, index) => ({
      ...item,
      coordinate: index === 0 ? [-122.68, 45.52] as [number, number] : [-122.67, 45.52] as [number, number],
      coordinateKind: "representative_point" as const,
    }))
    const ready = buildWalkRouteBatch(importedDay, resolvedPlaces)
    expect(ready.blocked).toEqual([])
    expect(ready.eligible).toHaveLength(1)
    expect(ready.eligible[0]).toMatchObject({
      workItemId: "activity-segment:md-activity-1:md-activity-1:source-mode",
      target: { kind: "activity-segment", activityId: "md-activity-1", segmentId: "md-activity-1:source-mode" },
      fromPlaceId: imported.places[0].id,
      toPlaceId: imported.places[1].id,
      fromCoordinate: [-122.68, 45.52],
      toCoordinate: [-122.67, 45.52],
    })
    expect(isWalkRouteWorkItemCurrent(ready.eligible[0], { ...ready.eligible[0] })).toBe(true)
    expect(isWalkRouteWorkItemCurrent(ready.eligible[0], { ...ready.eligible[0], legRevision: `${ready.eligible[0].legRevision}changed` })).toBe(false)
  })

  it("uses the first explicit origin and last explicit destination across a leg's segment structure", () => {
    const leg = reconnect("a", "b")
    leg.segments = [
      { ...leg.segments[0], fromPlaceId: "platform", toPlaceId: "concourse" },
      { ...leg.segments[0], id: "final-walk", fromPlaceId: "concourse", toPlaceId: "entrance" },
    ]
    expect(routeLegPlaceEndpoints(leg, "activity-origin", "activity-destination")).toEqual({
      fromPlaceId: "platform", toPlaceId: "entrance",
    })
    const plan = buildWalkRouteBatch(fixtureDay([leg]), [
      place("place-a", [-122.6, 45.5]), place("place-b", [-122.7, 45.6]),
      place("platform", [-122.61, 45.51]), place("concourse", [-122.62, 45.52]), place("entrance", [-122.63, 45.53]),
    ])
    expect(plan.eligible[0]).toMatchObject({ fromPlaceId: "platform", toPlaceId: "entrance" })
  })

  it("reports missing or invalid endpoints and skips transit, completed, and skipped edges", () => {
    const bus = reconnect("a", "b", "bus-gap")
    bus.mode = "bus"
    const skipped = reconnect("a", "c", "skipped-gap")
    const day = fixtureDay([reconnect("a", "b"), reconnect("a", "d", "unlocated-gap"), bus, skipped])
    day.activities[2].status = "skipped"
    const plan = buildWalkRouteBatch(day, [place("place-a", [-122.6, 45.5]), place("place-b", null)])

    expect(plan.eligible).toEqual([])
    expect(plan.blocked).toEqual([
      { legId: "gap", reason: "missing_destination" },
      { legId: "unlocated-gap", reason: "missing_destination" },
    ])

    const invalid = buildWalkRouteBatch(fixtureDay([reconnect("a", "b")]), [
      place("place-a", [NaN, 45.5]), place("place-b", [-122.7, 45.6]),
    ])
    expect(invalid.blocked).toEqual([{ legId: "gap", reason: "invalid_coordinate" }])
  })

  it("caps a requested batch and reports routes left for a later batch", () => {
    const legs = Array.from({ length: 3 }, (_, index) => reconnect("a", "b", `gap-${index}`))
    const plan = buildWalkRouteBatch(fixtureDay(legs), [
      place("place-a", [-122.6, 45.5]), place("place-b", [-122.7, 45.6]),
    ], 2)

    expect(plan.eligible.map((item) => item.legId)).toEqual(["gap-0", "gap-1"])
    expect(plan.omittedCount).toBe(1)
  })

  it("does not truncate route discovery by default", () => {
    const legs = Array.from({ length: 27 }, (_, index) => reconnect("a", "b", `gap-${index}`))
    const plan = buildWalkRouteBatch(fixtureDay(legs), [
      place("place-a", [-122.6, 45.5]), place("place-b", [-122.7, 45.6]),
    ])
    expect(plan.eligible).toHaveLength(27)
    expect(plan.omittedCount).toBe(0)
  })

  it("discards a route response when the mode, segment, endpoint, coordinate evidence, or leg revision changes", () => {
    const day = fixtureDay([reconnect("a", "b")])
    const places = [place("place-a", [-122.6, 45.5]), place("place-b", [-122.7, 45.6])]
    const item = buildWalkRouteBatch(day, places).eligible[0]
    expect(isWalkRouteWorkItemCurrent(item, { ...item })).toBe(true)
    expect(isWalkRouteWorkItemCurrent(item, { ...item, legRevision: `${item.legRevision}changed` })).toBe(false)
    expect(isWalkRouteWorkItemCurrent(item, { ...item, fromPlaceId: "wrong-place" })).toBe(false)
    expect(isWalkRouteWorkItemCurrent(item, { ...item, fromCoordinateRevision: "new-revision" })).toBe(false)
    expect(isWalkRouteWorkItemCurrent(item, { ...item, toCoordinate: [-122.71, 45.6] })).toBe(false)
    expect(isWalkRouteWorkItemCurrent(item, undefined)).toBe(false)

    const changedMode = fixtureDay([reconnect("a", "b")])
    changedMode.legs[0].mode = "bus"
    expect(isWalkRouteWorkItemCurrent(item, buildWalkRouteBatch(changedMode, places).eligible.find((current) => current.legId === item.legId))).toBe(false)

    const changedStructure = fixtureDay([reconnect("a", "b")])
    changedStructure.legs[0].segments.push({
      id: "new-wait", kind: "wait", mode: "unknown", departure: null, arrival: null,
      durationMinutes: null, durationStatus: "unknown", distanceKm: null, geometry: null,
      geometryQuality: "unknown", boardAt: null, exitAt: null, operatorPolicy: null,
      sourceUrl: null, sourceName: null, note: "",
    })
    expect(isWalkRouteWorkItemCurrent(item, buildWalkRouteBatch(changedStructure, places).eligible.find((current) => current.legId === item.legId))).toBe(false)

    const changedPlaceRevision = buildWalkRouteBatch(day, [
      { ...places[0], coordinate: [-122.61, 45.5] }, places[1],
    ]).eligible[0]
    expect(isWalkRouteWorkItemCurrent(item, changedPlaceRevision)).toBe(false)
  })

  it("discards a mixed-leg walking response when a sibling transit segment changes", () => {
    const leg = reconnect("a", "b", "mixed-route")
    leg.mode = "metro"
    leg.segments = [
      { ...leg.segments[0], id: "access-walk", kind: "walk", mode: "walk", fromPlaceId: "walk-origin", toPlaceId: "walk-destination" },
      { ...leg.segments[0], id: "metro-ride", kind: "ride", mode: "metro", geometry: [[-122.6, 45.5], [-122.7, 45.6]], geometryQuality: "reference" },
    ]
    const places = [place("place-a", [-122.6, 45.5]), place("place-b", [-122.7, 45.6]), place("walk-origin", [-122.61, 45.51]), place("walk-destination", [-122.62, 45.52])]
    const original = buildWalkRouteBatch(fixtureDay([leg]), places).eligible[0]
    const revisedLeg = { ...leg, segments: leg.segments.map((segment) => segment.id === "metro-ride" ? { ...segment, mode: "rail" as const } : segment) }
    const current = buildWalkRouteBatch(fixtureDay([revisedLeg]), places).eligible[0]

    expect(isWalkRouteWorkItemCurrent(original, current)).toBe(false)
  })

  it("replaces schematic lines while keeping timing and records estimate-only route evidence", () => {
    const item = {
      legId: "gap", fromActivityId: "a", toActivityId: "b", fromPlaceId: "place-a", toPlaceId: "place-b",
      fromCoordinate: [-122.6, 45.5] as [number, number], toCoordinate: [-122.7, 45.6] as [number, number],
      fromCoordinateRevision: "a", toCoordinateRevision: "b", legRevision: "c",
    }
    const reference = makeWalkReferenceSegment(item, {
      geometry: [[-122.6, 45.5], [-122.65, 45.55], [-122.7, 45.6]],
      durationMinutes: 12, distanceKm: 1.4, endpointSnapMeters: { from: 0, to: 0 }, model: "pedestrian", endpointUrl: "https://router.example/route",
    })
    const leg = reconnect("a", "b")
    leg.segments.push({
      id: "old-schematic", kind: "walk", mode: "walk", departure: "09:00", arrival: "09:10",
      durationMinutes: 10, durationStatus: "planned", distanceKm: null, geometry: [[-122.6, 45.5], [-122.7, 45.6]],
      geometryQuality: "schematic", boardAt: null, exitAt: null, operatorPolicy: null,
      sourceUrl: null, sourceName: null, note: "Illustrative line.",
    })

    const updated = replaceUnresolvedWalkGeometry(leg, reference)
    expect(updated.reconnectRequired).toBe(false)
    expect(updated.mode).toBe("walk")
    expect(updated.segments.map((segment) => segment.id)).toEqual(["valhalla-batch:gap"])
    expect(updated.segments[0]).toMatchObject({
      fromPlaceId: "place-a", toPlaceId: "place-b", geometryQuality: "reference",
      durationMinutes: 10, durationStatus: "planned", departure: "09:00", arrival: "09:10",
      geometryDurationMinutes: 12, geometryDirection: "forward",
      geometrySourceUrl: "https://router.example/route", geometrySourceModel: "pedestrian",
      geometryEndpointSnapMeters: { from: 0, to: 0 },
    })
    expect(updated.segments[0].note).toContain("not confirmed")
    expect(updated.segments[0].note).toContain("Previous itinerary note: Illustrative line.")
  })

  it("replaces only the chosen walk segment in a mixed leg and preserves its schedule and transit trace", () => {
    const item: Parameters<typeof makeWalkReferenceSegment>[0] = {
      workItemId: "leg-segment:metro:station-walk", target: { kind: "leg-segment", legId: "metro", segmentId: "station-walk" },
      legId: "leg-segment:metro:station-walk", fromActivityId: "a", toActivityId: "b",
      fromPlaceId: "walk-origin", toPlaceId: "walk-destination",
      fromCoordinate: [-122.6, 45.5], toCoordinate: [-122.7, 45.6],
      fromCoordinateRevision: "origin", toCoordinateRevision: "destination", legRevision: "revision",
    }
    const reference = makeWalkReferenceSegment(item, {
      geometry: [[-122.6, 45.5], [-122.65, 45.55], [-122.7, 45.6]],
      durationMinutes: 8, distanceKm: 0.7, endpointSnapMeters: { from: 3, to: 4 }, model: "pedestrian", endpointUrl: "https://router.example/route",
    })
    const transit = { id: "metro-ride", kind: "ride" as const, mode: "metro" as const, departure: "09:10", arrival: "09:22", durationMinutes: 12,
      durationStatus: "planned" as const, distanceKm: 2, geometry: [[-122.7, 45.6], [-122.8, 45.7]] as Segment["geometry"], geometryQuality: "reference" as const,
      boardAt: "Central platform", exitAt: "North exit", operatorPolicy: null, sourceUrl: "https://transit.example/route", sourceName: "Operator route", note: "Board train." }
    const leg = reconnect("a", "b", "metro")
    leg.mode = "metro"
    leg.reconnectRequired = false
    leg.geometryQuality = "reference"
    leg.segments = [
      { ...leg.segments[0], id: "station-walk", kind: "walk", mode: "walk", fromPlaceId: "walk-origin", toPlaceId: "walk-destination", departure: "09:00", arrival: "09:10", durationMinutes: 10, durationStatus: "planned", note: "Use the sheltered entrance." },
      transit,
    ]

    const updated = replaceUnresolvedWalkSegmentGeometry(leg, "station-walk", reference)
    expect(updated.mode).toBe("metro")
    expect(updated.reconnectRequired).toBe(false)
    expect(updated.segments[0]).toMatchObject({
      id: "station-walk", geometryQuality: "reference", departure: "09:00", arrival: "09:10",
      durationMinutes: 10, durationStatus: "planned", geometryDurationMinutes: 8,
      fromPlaceId: "walk-origin", toPlaceId: "walk-destination",
    })
    expect(updated.segments[0].note).toContain("Use the sheltered entrance.")
    expect(updated.segments[1]).toBe(transit)
  })

  it("leaves a walking leg with an explicit wait for manual review", () => {
    const leg = reconnect("a", "b")
    leg.segments.push({
      id: "family-wait", kind: "wait", mode: "unknown", departure: "09:10", arrival: "09:25",
      durationMinutes: 15, durationStatus: "planned", distanceKm: null, geometry: null,
      geometryQuality: "unknown", boardAt: null, exitAt: null, operatorPolicy: null,
      sourceUrl: "https://example.com/itinerary", sourceName: "Family itinerary", note: "Wait for shuttle.",
    })

    expect(buildWalkRouteBatch(fixtureDay([leg]), [
      place("place-a", [-122.6, 45.5]), place("place-b", [-122.7, 45.6]),
    ])).toMatchObject({ eligible: [], blocked: [{ legId: "gap", reason: "needs_review" }] })
  })

  it("does not send a bicycle or transfer segment to pedestrian routing", () => {
    const leg = reconnect("a", "b")
    leg.segments.push({
      id: "other-mode", kind: "unknown", mode: "bike", departure: null, arrival: null,
      durationMinutes: null, durationStatus: "unknown", distanceKm: null, geometry: null,
      geometryQuality: "unknown", boardAt: null, exitAt: null, operatorPolicy: null,
      sourceUrl: null, sourceName: null, note: "Mode requires review.",
    })

    expect(buildWalkRouteBatch(fixtureDay([leg]), [
      place("place-a", [-122.6, 45.5]), place("place-b", [-122.7, 45.6]),
    ])).toMatchObject({ eligible: [], blocked: [{ legId: "gap", reason: "needs_review" }] })
  })
})
