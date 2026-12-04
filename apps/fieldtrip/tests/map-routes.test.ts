import { describe, expect, it } from "vitest"
import type { Activity, DayPlan, RouteLeg, Segment } from "../src/domain/model"
import { buildMapRouteFeatures, mapSegmentCoordinates, routeContinuityEvidence, routeContinuitySummary, routeGeometryCoverage, routeSegmentSummary } from "../src/domain/map-routes"

function segment(id: string, kind: Segment["kind"], geometryQuality: Segment["geometryQuality"], geometry: Segment["geometry"]): Segment {
  return {
    id, kind, mode: kind === "walk" ? "walk" : "rail", fromPlaceId: `${id}:from`, toPlaceId: `${id}:to`,
    departure: null, arrival: null, durationMinutes: null, durationStatus: "unknown", distanceKm: null, geometry,
    geometryQuality, boardAt: null, exitAt: null, operatorPolicy: null, sourceUrl: null, sourceName: null, note: "",
  }
}

const first = segment("ride-a", "ride", "verified", [[141.0, 43.0], [141.01, 43.01]])
const transfer = segment("transfer", "transfer", "reference", [[141.3, 43.1], [141.31, 43.11]])
const missing = segment("ride-b", "ride", "unknown", null)
const schematic = segment("walk-c", "walk", "schematic", [[141.5, 43.2], [141.51, 43.21]])
const wait = segment("wait", "wait", "verified", [[141.2, 43.2], [141.21, 43.21]])

const leg: RouteLeg = {
  id: "leg-a", fromActivityId: "from", toActivityId: "to", mode: "rail", label: "Example journey",
  segments: [first, transfer, missing, schematic, wait], geometryQuality: "unknown", branchKind: "main", continuityGroup: null, reconnectRequired: false,
}

const day = {
  id: "day-a", date: "2027-01-01", label: "Day 1", startTime: null, endTime: null, protectedWindows: [], lastDeparture: null,
  activities: [], legs: [leg],
} as DayPlan

describe("segment-level map geometry", () => {
  it("emits separate features for each sourced segment and keeps schematic geometry explicitly marked", () => {
    const features = buildMapRouteFeatures([day], "leg-a", null).features
    expect(features.map((feature) => feature.properties?.segmentId)).toEqual(["ride-a", "transfer", "walk-c"])
    expect(features[0].geometry.coordinates).toEqual(first.geometry)
    expect(features[0].properties?.directional).toBe(true)
    expect(features[1].geometry.coordinates).toEqual(transfer.geometry)
    expect(features[1].properties?.directional).toBe(true)
    expect(features[2].properties?.geometryQuality).toBe("schematic")
    expect(features[2].properties?.segmentIndex).toBe(3)
    expect(features[2].properties?.weight).toBe(6)
  })

  it("keeps an undirected corridor visible without a direction cue", () => {
    const corridor = { ...transfer, mode: "rail" as const, geometryDirection: "unknown" as const }
    const corridorDay = { ...day, legs: [{ ...leg, segments: [corridor] }] }
    const feature = buildMapRouteFeatures([corridorDay], "leg-a", null).features[0]
    expect(feature.properties?.geometryQuality).toBe("reference")
    expect(feature.properties?.directional).toBe(false)

    const legacyCorridor = { ...corridor, geometryDirection: undefined, sourceName: "MLIT N02-25" }
    const legacyDay = { ...day, legs: [{ ...leg, segments: [legacyCorridor] }] }
    expect(buildMapRouteFeatures([legacyDay], "leg-a", null).features[0].properties?.directional).toBe(false)
  })

  it("does not draw unknown, wait, buffer, or invalid geometry as a route", () => {
    expect(mapSegmentCoordinates(missing)).toBeNull()
    expect(mapSegmentCoordinates(wait)).toBeNull()
    expect(mapSegmentCoordinates(segment("buffer", "buffer", "verified", [[141, 43], [141.01, 43.01]]))).toBeNull()
    expect(mapSegmentCoordinates(segment("bad", "ride", "verified", [[141, 43], [999, 43]]))).toBeNull()
  })

  it("reports path-bearing segment coverage instead of counting any geometry on a leg", () => {
    expect(routeGeometryCoverage([day])).toEqual({ total: 4, verified: 1, reference: 1, schematic: 1, mapped: 3, unknown: 1 })
    expect(routeSegmentSummary(schematic, "en")).toContain("not a route")
    expect(routeSegmentSummary(missing, "ko")).toContain("경로 형태 미확인")
  })

  it("keeps planned and unknown duration evidence visible in the route summary", () => {
    const planned = { ...missing, departure: "11:29", arrival: "12:10", durationMinutes: 41, durationStatus: "planned" as const }
    const unknown = { ...planned, durationStatus: "unknown" as const }
    expect(routeSegmentSummary(planned, "en")).toContain("11:29 → 12:10")
    expect(routeSegmentSummary(planned, "en")).toContain("41 min planned")
    expect(routeSegmentSummary(unknown, "en")).toContain("41 min status unknown")
  })

  it("measures adjacent segment join evidence without claiming route continuity", () => {
    const sharedStopNext = segment("ride-b", "ride", "reference", [[141.02, 43.02], [141.03, 43.03]])
    sharedStopNext.fromPlaceId = first.toPlaceId
    const differentStopNext = segment("ride-c", "ride", "unknown", null)
    differentStopNext.fromPlaceId = "unmatched-place"
    const evidence = routeContinuityEvidence([first, wait, sharedStopNext, differentStopNext])
    expect(evidence).toEqual({
      junctionCount: 2,
      sharedStopIdCount: 1,
      mismatchedStopIdCount: 1,
      unknownStopIdCount: 0,
      measuredEndpointGapCount: 1,
      unmeasuredEndpointGapCount: 1,
      largestEndpointGapMeters: expect.any(Number),
    })
    expect(routeContinuitySummary([first, sharedStopNext, differentStopNext], "en")).toContain("1 place ID mismatch")
    expect(routeContinuitySummary([first], "en")).toBeNull()
  })

  it("includes every geometry segment attached to a transport activity", () => {
    const activity = {
      id: "transport", status: "planned", transport: { mode: "rail" }, segments: [first, transfer],
    } as Activity
    const activityDay = { ...day, legs: [], activities: [activity] }
    const features = buildMapRouteFeatures([activityDay], null, "transport").features
    expect(features.map((feature) => feature.properties?.segmentId)).toEqual(["ride-a", "transfer"])
    expect(features.every((feature) => feature.properties?.activityId === "transport")).toBe(true)
  })
})
