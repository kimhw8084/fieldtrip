import { describe, expect, it } from "vitest"
import type { Activity, DayPlan, Place, RouteLeg } from "../src/domain/model"
import { buildWalkRouteBatch, makeWalkReferenceSegment, replaceUnresolvedWalkGeometry } from "../src/domain/route-batch"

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
  it("keeps endpoint direction and lists only reconnectable walking gaps", () => {
    const plan = buildWalkRouteBatch(fixtureDay([reconnect("a", "b")]), [
      place("place-a", [-122.6, 45.5]),
      place("place-b", [-122.7, 45.6]),
    ])

    expect(plan.blocked).toEqual([])
    expect(plan.eligible).toEqual([{
      legId: "gap", fromActivityId: "a", toActivityId: "b", fromPlaceId: "place-a", toPlaceId: "place-b",
      fromCoordinate: [-122.6, 45.5], toCoordinate: [-122.7, 45.6],
    }])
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

  it("replaces schematic lines while keeping timing and records estimate-only route evidence", () => {
    const item = {
      legId: "gap", fromActivityId: "a", toActivityId: "b", fromPlaceId: "place-a", toPlaceId: "place-b",
      fromCoordinate: [-122.6, 45.5] as [number, number], toCoordinate: [-122.7, 45.6] as [number, number],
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
