import { describe, expect, it } from "vitest"
import type { Activity, DayPlan, Place, RouteLeg, Scenario, Segment } from "../src/domain/model"
import { invalidateRoutesForPlaceCoordinateChange, newlyEligibleWalkRouteJobs } from "../src/domain/route-recalculation"

function activity(id: string, placeId: string): Activity {
  return {
    id, placeId, title: id, localTitle: null, kind: "place", priority: "optional", status: "planned",
    targetStart: null, targetEnd: null, targetTimeText: null, timeStatus: "unknown", durationMinutes: null,
    delayMinutes: 0, fixed: false, fixedReason: null, openingWindow: null, dependencies: [], branchKind: "main",
    reason: "", notes: "",
  }
}

function segment(fromPlaceId: string, toPlaceId: string, geometry: Segment["geometry"]): Segment {
  return {
    id: "segment", kind: "walk", mode: "walk", fromPlaceId, toPlaceId,
    departure: null, arrival: null, durationMinutes: 12, durationStatus: "estimate", distanceKm: 0.8,
    geometry, geometryQuality: geometry ? "reference" : "unknown", geometrySourceUrl: "https://router.example/route",
    geometrySourceName: "Valhalla route engine", geometrySourceModel: "pedestrian", geometryDistanceKm: 0.8,
    geometryDurationMinutes: 12, geometryEndpointSnapMeters: { from: 4, to: 5 }, boardAt: null, exitAt: null,
    operatorPolicy: null, sourceUrl: "https://router.example/route", sourceName: "Valhalla route engine", note: "Provider estimate.",
  }
}

function leg(id: string, fromActivityId: string, toActivityId: string, fromPlaceId: string, toPlaceId: string, routeSegment: Segment): RouteLeg {
  return {
    id, fromActivityId, toActivityId, mode: "walk", label: `${fromActivityId} → ${toActivityId}`,
    segments: [routeSegment], geometryQuality: routeSegment.geometryQuality, branchKind: "main", continuityGroup: null,
    reconnectRequired: false,
  }
}

function scenario(legs: RouteLeg[]): Scenario {
  const day: DayPlan = {
    id: "day-1", date: "2027-06-01", label: "Day 1", startTime: null, endTime: null, protectedWindows: [],
    lastDeparture: null,
    activities: [activity("a", "place-a"), activity("b", "place-b"), activity("c", "place-c")], legs,
  }
  return { id: "working", name: "Working", parentScenarioId: "base", createdAt: "2026-01-01T00:00:00.000Z", immutable: false, days: [day], edits: [] }
}

const places: Place[] = [
  { id: "place-a", name: "A", localName: null, coordinate: [-122.68, 45.52], coordinateKind: "venue_entrance", address: null, sourceUrl: null, evidence: [], familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null }, photoIds: [] },
  { id: "place-b", name: "B", localName: null, coordinate: [-122.67, 45.52], coordinateKind: "representative_point", address: null, sourceUrl: null, evidence: [], familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null }, photoIds: [] },
  { id: "place-c", name: "C", localName: null, coordinate: [-122.66, 45.52], coordinateKind: "venue_entrance", address: null, sourceUrl: null, evidence: [], familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null }, photoIds: [] },
]

describe("route recalculation after edits", () => {
  it("queues a route when a previously missing stop point becomes known", () => {
    const scenarioWithMissingPoint = scenario([
      { ...leg("reconnect:a:c", "a", "c", "place-a", "place-c", segment("place-a", "place-c", null)), mode: "unknown", reconnectRequired: true },
    ])
    const missingPlaces = places.map((place) => place.id === "place-c" ? { ...place, coordinate: null } : place)

    expect(newlyEligibleWalkRouteJobs(scenarioWithMissingPoint, scenarioWithMissingPoint, missingPlaces, places)).toEqual([
      { dayId: "day-1", legIds: ["reconnect:a:c"] },
    ])
  })

  it("queues only newly connected walking legs after a scenario change", () => {
    const before = scenario([leg("a-b", "a", "b", "place-a", "place-b", segment("place-a", "place-b", [[-122.68, 45.52], [-122.67, 45.52]]))])
    const after = scenario([{ ...leg("reconnect:a:c", "a", "c", "place-a", "place-c", segment("place-a", "place-c", null)), mode: "unknown", reconnectRequired: true }])

    expect(newlyEligibleWalkRouteJobs(before, after, places)).toEqual([{ dayId: "day-1", legIds: ["reconnect:a:c"] }])
  })

  it("requeues an unresolved edge when the actual endpoint coordinate revision changes", () => {
    const unresolved = scenario([{ ...leg("a-b", "a", "b", "place-a", "place-b", segment("place-a", "place-b", null)), geometryQuality: "unknown" }])
    const movedPlaces = places.map((place) => place.id === "place-b" ? { ...place, coordinate: [-122.65, 45.53] as [number, number] } : place)
    expect(newlyEligibleWalkRouteJobs(unresolved, unresolved, places, movedPlaces)).toEqual([{ dayId: "day-1", legIds: ["a-b"] }])

    const revisedEvidence = movedPlaces.map((place) => place.id === "place-b" ? {
      ...place,
      coordinate: places.find((candidate) => candidate.id === "place-b")!.coordinate,
      evidence: [{ id: "new-coordinate-source", field: "coordinate", sourceUrl: "https://map.example/place-b", sourceName: "Map source", observedAt: "2026-12-05T12:00:00.000Z", validUntil: null, status: "unverified" as const, note: "Reviewed again." }],
    } : place)
    expect(newlyEligibleWalkRouteJobs(unresolved, unresolved, places, revisedEvidence)).toEqual([{ dayId: "day-1", legIds: ["a-b"] }])
  })

  it("clears stale geometry and exposes the affected walk for rerouting", () => {
    const before = scenario([
      leg("a-b", "a", "b", "place-a", "place-b", segment("place-a", "place-b", [[-122.68, 45.52], [-122.67, 45.52]])),
      leg("b-c", "b", "c", "place-b", "place-c", segment("place-b", "place-c", [[-122.67, 45.52], [-122.66, 45.52]])),
    ])
    const after = invalidateRoutesForPlaceCoordinateChange(before, "place-b")

    expect(after).not.toBe(before)
    expect(after.days[0].legs[0].segments[0].geometry).toBeNull()
    expect(after.days[0].legs[0].segments[0].geometryQuality).toBe("unknown")
    expect(after.days[0].legs[0].segments[0].durationStatus).toBe("stale")
    expect(after.days[0].legs[0].reconnectRequired).toBe(true)
    expect(after.days[0].legs[1].reconnectRequired).toBe(true)
    expect(newlyEligibleWalkRouteJobs(before, after, places)).toEqual([{ dayId: "day-1", legIds: ["a-b", "b-c"] }])
  })

  it("invalidates a line when a changed place is an explicit segment endpoint", () => {
    const route = leg("platform-to-entrance", "a", "b", "place-a", "place-b", segment("platform", "entrance", [[-122.6, 45.5], [-122.61, 45.51]]))
    const before = scenario([route])
    const after = invalidateRoutesForPlaceCoordinateChange(before, "platform")
    expect(after.days[0].legs[0].segments[0].geometry).toBeNull()
    expect(after.days[0].legs[0].reconnectRequired).toBe(true)
  })

  it("invalidates only the affected segment inside a multimodal leg", () => {
    const accessWalk = segment("place-a", "place-b", [[-122.68, 45.52], [-122.67, 45.52]])
    const transitRide = { ...segment("place-b", "place-c", [[-122.67, 45.52], [-122.66, 45.52]]), id: "metro-ride", kind: "ride" as const, mode: "metro" as const }
    const mixedLeg: RouteLeg = {
      ...leg("mixed", "a", "b", "place-a", "place-b", accessWalk),
      mode: "metro", reconnectRequired: false, segments: [accessWalk, transitRide],
    }
    const after = invalidateRoutesForPlaceCoordinateChange(scenario([mixedLeg]), "place-a")
    const updatedSegments = after.days[0].legs[0].segments

    expect(updatedSegments[0].geometry).toBeNull()
    expect(updatedSegments[0].geometryQuality).toBe("unknown")
    expect(updatedSegments[1].geometry).toEqual(transitRide.geometry)
    expect(updatedSegments[1].geometryQuality).toBe("reference")
    expect(after.days[0].legs[0].mode).toBe("metro")
  })

  it("uses the activity endpoint only when a segment has no explicit endpoint on that side", () => {
    const partiallyBound = { ...segment("platform", "", [[-122.68, 45.52], [-122.67, 45.52]]), toPlaceId: null }
    const before = scenario([leg("partial", "a", "b", "place-a", "place-b", partiallyBound)])
    const after = invalidateRoutesForPlaceCoordinateChange(before, "place-b")

    expect(after.days[0].legs[0].segments[0].geometry).toBeNull()
    expect(after.days[0].legs[0].segments[0].geometryQuality).toBe("unknown")
  })

  it("invalidates and requeues imported activity-level routes when an endpoint changes", () => {
    const importedWalk: Activity = {
      ...activity("source-walk", "place-a"),
      kind: "transport",
      segments: [segment("place-a", "place-b", [[-122.68, 45.52], [-122.67, 45.52]])],
    }
    const before = scenario([])
    before.days[0].activities.push(importedWalk)
    const after = invalidateRoutesForPlaceCoordinateChange(before, "place-b")
    const stale = after.days[0].activities.find((item) => item.id === "source-walk")!.segments![0]
    expect(stale.geometry).toBeNull()
    expect(stale.geometryQuality).toBe("unknown")
    expect(stale.durationStatus).toBe("stale")
    expect(newlyEligibleWalkRouteJobs(before, after, places)).toEqual([{
      dayId: "day-1",
      legIds: ["activity-segment:source-walk:segment"],
    }])
  })
})
