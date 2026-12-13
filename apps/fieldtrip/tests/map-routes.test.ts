import { describe, expect, it } from "vitest"
import type { Activity, DayPlan, RouteLeg, Segment } from "../src/domain/model"
import { buildMapRouteFeatures, buildMapTransitStopFeatures, journeyTransitStopsForSegment, mapSegmentCoordinates, mapStopOrderByPlaceId, plannedPlaybackPosition, plannedPositionOnRoute, routeContinuityEvidence, routeContinuitySummary, routeGeometryCoverage, routeJourneyLabel, routeSegmentSummary, transitStopDisplayName } from "../src/domain/map-routes"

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
  it("numbers pins by their first grounded activity and day, including leg endpoints but excluding skipped visits", () => {
    const origin = { id: "activity-a", placeId: "place-a", status: "planned" } as Activity
    const destination = { id: "activity-b", placeId: "place-b", status: "planned" } as Activity
    const skipped = { id: "activity-skipped", placeId: "place-skipped", status: "skipped" } as Activity
    const sourcedRoute = { ...first, fromPlaceId: "place-a", toPlaceId: "place-b" }
    const firstDay = {
      ...day,
      activities: [origin, destination, skipped],
      legs: [{ ...leg, fromActivityId: origin.id, toActivityId: destination.id, segments: [sourcedRoute] }],
    }
    const secondDay = {
      ...day,
      id: "day-b",
      date: "2027-01-02",
      activities: [
        { id: "activity-c", placeId: "place-c", status: "planned" },
        { id: "activity-repeat", placeId: "place-a", status: "planned" },
      ] as Activity[],
      legs: [],
    }

    expect([...mapStopOrderByPlaceId([firstDay, secondDay])]).toEqual([
      ["place-a", { dayId: "day-a", order: 1, visits: [{ dayId: "day-a", order: 1 }, { dayId: "day-b", order: 2 }] }],
      ["place-b", { dayId: "day-a", order: 2, visits: [{ dayId: "day-a", order: 2 }] }],
      ["place-c", { dayId: "day-b", order: 1, visits: [{ dayId: "day-b", order: 1 }] }],
    ])
  })

  it("does not count intermediate boarding or transfer places as itinerary visits", () => {
    const origin = { id: "activity-a", placeId: "place-a", status: "planned" } as Activity
    const destination = { id: "activity-b", placeId: "place-b", status: "planned" } as Activity
    const journey = {
      ...leg,
      fromActivityId: origin.id,
      toActivityId: destination.id,
      segments: [
        { ...first, id: "walk-to-stop", fromPlaceId: "place-a", toPlaceId: "boarding-stop" },
        { ...transfer, id: "wait-at-stop", fromPlaceId: "boarding-stop", toPlaceId: "boarding-stop" },
        { ...first, id: "ride-from-stop", fromPlaceId: "boarding-stop", toPlaceId: "place-b" },
      ],
    }
    const mapped = mapStopOrderByPlaceId([{ ...day, activities: [origin, destination], legs: [journey] }])

    expect(mapped.get("place-a")).toMatchObject({ order: 1 })
    expect(mapped.get("place-b")).toMatchObject({ order: 2 })
    expect(mapped.has("boarding-stop")).toBe(false)
  })

  it("numbers only the endpoints of a multi-segment transport activity", () => {
    const activity = {
      id: "transport-activity",
      status: "planned",
      kind: "transport",
      transport: { mode: "bus", fromPlaceId: "place-a", toPlaceId: "place-b" },
      segments: [
        { ...first, id: "activity-walk-to-stop", fromPlaceId: "place-a", toPlaceId: "boarding-stop" },
        { ...transfer, id: "activity-wait-at-stop", fromPlaceId: "boarding-stop", toPlaceId: "boarding-stop" },
        { ...first, id: "activity-bus-ride", fromPlaceId: "boarding-stop", toPlaceId: "place-b" },
      ],
    } as Activity
    const mapped = mapStopOrderByPlaceId([{ ...day, activities: [activity], legs: [] }])

    expect(mapped.get("place-a")).toMatchObject({ order: 1 })
    expect(mapped.get("place-b")).toMatchObject({ order: 1 })
    expect(mapped.has("boarding-stop")).toBe(false)
  })

  it("does not present an unrecorded connection as a transfer", () => {
    const unknownConnector: Segment = { ...missing, id: "unknown-connector", mode: "unknown", kind: "transfer" }
    expect(routeJourneyLabel([unknownConnector], "en")).toBe("Journey not recorded")
    expect(routeJourneyLabel([], "ko")).toBe("이동 정보 미기록")
    expect(routeSegmentSummary(unknownConnector, "en")).toContain("Journey not recorded")
    expect(routeSegmentSummary(unknownConnector, "en")).not.toContain("transfer")
  })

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

  it("emphasizes one selected segment within a multi-segment journey", () => {
    const features = buildMapRouteFeatures([day], "leg-a", null, [day], "active", "day", "transfer").features
    expect(features.map((feature) => [feature.properties?.segmentId, feature.properties?.weight])).toEqual([
      ["ride-a", 6],
      ["transfer", 8],
      ["walk-c", 6],
    ])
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
    expect(routeGeometryCoverage([day], new Set(["walk"]))).toEqual({ total: 1, verified: 0, reference: 0, schematic: 1, mapped: 1, unknown: 0 })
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

  it("plays a planned cursor only with a known forward line and bounded times", () => {
    const line: [number, number][] = [[141, 43], [141.02, 43]]
    const position = plannedPositionOnRoute(line, "10:00", "11:00", 630, true)
    expect(position?.[0]).toBeCloseTo(141.01, 3)
    expect(position?.[1]).toBeCloseTo(43, 3)
    const earlier = plannedPositionOnRoute(line, "10:00", "11:00", 615, true)
    const later = plannedPositionOnRoute(line, "10:00", "11:00", 645, true)
    expect(earlier).not.toBeNull()
    expect(later).not.toBeNull()
    expect(later![0]).toBeGreaterThan(earlier![0])
    expect(plannedPositionOnRoute(line, "10:00", "11:00", 30, false)).toBeNull()
    expect(plannedPositionOnRoute(line, "10:00", "11:00", 659, true)).not.toBeNull()
    expect(plannedPositionOnRoute(line, "11:00", "10:00", 630, true)).toBeNull()
    expect(plannedPositionOnRoute(line, "10:00", null, 630, true)).toBeNull()
  })

  it("follows the latest departed sourced segment when planned route times overlap", () => {
    const earlier = {
      ...segment("earlier-bus", "ride", "reference", [[1, 1], [2, 2]]),
      mode: "bus" as const,
      departure: "09:00",
      arrival: "10:00",
      geometryDirection: "forward" as const,
    }
    const later = {
      ...segment("later-walk", "walk", "reference", [[10, 10], [11, 11]]),
      departure: "09:30",
      arrival: "09:50",
      geometryDirection: "forward" as const,
    }

    expect(plannedPlaybackPosition([
      { segment: earlier, departure: earlier.departure, arrival: earlier.arrival, directionKnown: true },
      { segment: later, departure: later.departure, arrival: later.arrival, directionKnown: true },
    ], 9 * 60 + 40)).toEqual({ coordinate: [10.5, 10.5], segment: later })
    expect(plannedPlaybackPosition([
      { segment: earlier, departure: earlier.departure, arrival: earlier.arrival, directionKnown: true },
    ], 9 * 60 + 40)?.segment.id).toBe("earlier-bus")
  })

  it("keeps a date's route identity color when other days are filtered out", () => {
    const otherDay = { ...day, id: "day-b", date: "2027-01-02", legs: [{ ...leg, id: "leg-b" }] }
    const thirdDay = { ...day, id: "day-c", date: "2027-01-03", legs: [{ ...leg, id: "leg-c" }] }
    const all = buildMapRouteFeatures([day, otherDay, thirdDay], null, null)
    const filtered = buildMapRouteFeatures([thirdDay], null, null, [day, otherDay, thirdDay])
    const allThirdDay = all.features.find((feature) => feature.properties?.dayId === thirdDay.id)
    expect(filtered.features[0].properties?.color).toBe(allThirdDay?.properties?.color)
    expect(filtered.features[0].properties?.offset).toBe(0)
  })

  it("can color each route by its travel mode without changing day identity colors", () => {
    const dayColor = buildMapRouteFeatures([day], "leg-a", null).features
    const modeColor = buildMapRouteFeatures([day], "leg-a", null, [day], "active", "mode").features
    expect(new Set(dayColor.map((feature) => feature.properties?.color)).size).toBe(1)
    expect(modeColor.filter((feature) => feature.properties?.mode === "rail").map((feature) => feature.properties?.color).every((color) => color === modeColor[0].properties?.color)).toBe(true)
    expect(modeColor.find((feature) => feature.properties?.mode === "rail")?.properties?.color)
      .not.toBe(modeColor.find((feature) => feature.properties?.mode === "walk")?.properties?.color)
  })

  it("maps ordered sourced transit stop points and omits unknown or invalid coordinates", () => {
    const busSegment: Segment = {
      ...first,
      id: "bus-with-stops",
      mode: "bus",
      transitStops: [
        { id: "stop-3", sequence: 3, name: "Reference stop", coordinate: [141.03, 43.03], coordinateQuality: "reference", sourceName: "Synthetic source", sourceUrl: null, sourceRevision: "test-only", attribution: "Synthetic attribution", license: null },
        { id: "stop-1", sequence: 1, name: "Verified stop", coordinate: [141.01, 43.01], coordinateQuality: "verified", sourceName: "Synthetic source", sourceUrl: null, sourceRevision: "test-only", attribution: "Synthetic attribution", license: null },
        { id: "stop-2", sequence: 2, name: "Unknown stop", coordinate: [141.02, 43.02], coordinateQuality: "unknown", sourceName: null, sourceUrl: null, sourceRevision: null, attribution: null, license: null },
        { id: "stop-invalid", sequence: 4, name: "Invalid stop", coordinate: [999, 43], coordinateQuality: "verified", sourceName: null, sourceUrl: null, sourceRevision: null, attribution: null, license: null },
      ],
    }
    const busDay = { ...day, legs: [{ ...leg, segments: [busSegment] }] }
    const features = buildMapTransitStopFeatures([busDay], "leg-a", null, [busDay], "active", "mode").features
    expect(features.map((feature) => feature.properties.sequence)).toEqual([1, 3])
    expect(features[0].properties).toMatchObject({ coordinateQuality: "verified", selected: true, mode: "bus", sourceName: "Synthetic source", sourceRevision: "test-only" })
    expect(features[1].properties).toMatchObject({ coordinateQuality: "reference", selected: true, attribution: "Synthetic attribution" })
    const focusedStops = buildMapTransitStopFeatures([busDay], null, null, [busDay], "active", "mode", "en", busSegment.id).features
    expect(focusedStops.every((feature) => feature.properties.selected)).toBe(true)
  })

  it("uses the selected language for translated transit stop labels on the map", () => {
    const stop = {
      id: "sourced-stop", sequence: 1, name: "元の停留所", localName: "한국어 정류장", englishName: "English stop", koreanName: "한국어 정류장",
      coordinate: [141.01, 43.01] as [number, number], coordinateQuality: "reference" as const,
      sourceUrl: "https://transit.example/feed.zip", sourceName: "Synthetic GTFS", sourceRevision: "feed-hash", attribution: "Attribution", license: "CC BY",
    }
    const translatedSegment: Segment = { ...first, mode: "bus", transitStops: [stop] }
    const translatedDay = { ...day, legs: [{ ...leg, segments: [translatedSegment] }] }
    expect(transitStopDisplayName(stop, "en")).toBe("English stop")
    expect(transitStopDisplayName(stop, "ko")).toBe("한국어 정류장")
    expect(buildMapTransitStopFeatures([translatedDay], "leg-a", null, [translatedDay], "active", "day", "ko").features[0].properties.name).toBe("한국어 정류장")
  })

  it("keeps full source-route stops visually distinct from stops used by the journey segment", () => {
    const sourcedSegment: Segment = {
      ...first,
      id: "rail-with-source-route-stops",
      mode: "rail",
      routeRelation: {
        id: "relation:synthetic-1",
        name: "Synthetic source route",
        ref: null,
        operator: "Synthetic operator",
        routeType: "train",
        directionInItinerary: "forward",
        orderedStops: ["Start", "Middle", "End"],
        sourceUrl: "https://www.openstreetmap.org/relation/1",
        transitStops: [
          { id: "osm-node:101", sequence: 1, name: "Start", coordinate: [141, 43], coordinateQuality: "reference", sourceUrl: "https://www.openstreetmap.org/node/101", sourceName: "OpenStreetMap stop/platform node", sourceRevision: "v1 · 2026-01-01T00:00:00Z", attribution: "© OpenStreetMap contributors", license: "ODbL 1.0" },
          { id: "osm-node:102", sequence: 2, name: "Middle", coordinate: [141.01, 43.01], coordinateQuality: "reference", sourceUrl: "https://www.openstreetmap.org/node/102", sourceName: "OpenStreetMap stop/platform node", sourceRevision: "v2 · 2026-01-01T00:00:00Z", attribution: "© OpenStreetMap contributors", license: "ODbL 1.0" },
          { id: "osm-node:103", sequence: 3, name: "End", coordinate: [141.02, 43.02], coordinateQuality: "reference", sourceUrl: "https://www.openstreetmap.org/node/103", sourceName: "OpenStreetMap stop/platform node", sourceRevision: "v3 · 2026-01-01T00:00:00Z", attribution: "© OpenStreetMap contributors", license: "ODbL 1.0" },
          { id: "ambiguous-stop", sequence: 4, name: "Unknown stop", coordinate: null, coordinateQuality: "unknown", sourceUrl: null, sourceName: "Ambiguous name match · not plotted", sourceRevision: null, attribution: null, license: null },
        ],
      },
    }
    const sourceRouteDay = { ...day, legs: [{ ...leg, segments: [sourcedSegment] }] }
    const points = buildMapTransitStopFeatures([sourceRouteDay], "leg-a", null).features
    expect(points.map((feature) => feature.properties.scope)).toEqual(["source-route", "source-route", "source-route"])
    expect(points.map((feature) => feature.properties.sequence)).toEqual([1, 2, 3])
    expect(points.every((feature) => feature.properties.coordinateQuality === "reference")).toBe(true)
    expect(points.every((feature) => feature.properties.sourceUrl?.startsWith("https://www.openstreetmap.org/node/") === true)).toBe(true)
  })

  it("maps only the source stops between exact boarding and exit endpoints", () => {
    const sourcedSegment: Segment = {
      ...first,
      id: "rail-with-bounded-journey-stops",
      mode: "rail",
      routeRelation: {
        id: "relation:synthetic-1",
        name: "Synthetic source route",
        ref: null,
        operator: "Synthetic operator",
        routeType: "train",
        directionInItinerary: "reverse",
        orderedStops: ["Start", "Middle", "End"],
        sourceUrl: "https://www.openstreetmap.org/relation/1",
        journeyStopRange: { fromStopId: "osm-node:103", toStopId: "osm-node:101" },
        transitStops: [
          { id: "osm-node:101", sequence: 1, name: "Start", coordinate: [141, 43], coordinateQuality: "reference", sourceUrl: "https://www.openstreetmap.org/node/101", sourceName: "OpenStreetMap stop/platform node", sourceRevision: "v1 · 2026-01-01T00:00:00Z", attribution: "© OpenStreetMap contributors", license: "ODbL 1.0" },
          { id: "osm-node:102", sequence: 2, name: "Middle", coordinate: [141.01, 43.01], coordinateQuality: "reference", sourceUrl: "https://www.openstreetmap.org/node/102", sourceName: "OpenStreetMap stop/platform node", sourceRevision: "v2 · 2026-01-01T00:00:00Z", attribution: "© OpenStreetMap contributors", license: "ODbL 1.0" },
          { id: "osm-node:103", sequence: 3, name: "End", coordinate: [141.02, 43.02], coordinateQuality: "reference", sourceUrl: "https://www.openstreetmap.org/node/103", sourceName: "OpenStreetMap stop/platform node", sourceRevision: "v3 · 2026-01-01T00:00:00Z", attribution: "© OpenStreetMap contributors", license: "ODbL 1.0" },
          { id: "osm-node:104", sequence: 4, name: "Beyond exit", coordinate: [141.03, 43.03], coordinateQuality: "reference", sourceUrl: "https://www.openstreetmap.org/node/104", sourceName: "OpenStreetMap stop/platform node", sourceRevision: "v4 · 2026-01-01T00:00:00Z", attribution: "© OpenStreetMap contributors", license: "ODbL 1.0" },
        ],
      },
    }
    const boundedDay = { ...day, legs: [{ ...leg, segments: [sourcedSegment] }] }
    const journeyStops = journeyTransitStopsForSegment(sourcedSegment)
    expect(journeyStops.map((stop) => stop.name)).toEqual(["End", "Middle", "Start"])
    expect(journeyStops.map((stop) => stop.sequence)).toEqual([1, 2, 3])
    const points = buildMapTransitStopFeatures([boundedDay], "leg-a", null).features
    expect(points.map((feature) => feature.properties.scope)).toEqual(["journey", "journey", "journey"])
    expect(points.map((feature) => feature.properties.sequence)).toEqual([1, 2, 3])
    expect(points.map((feature) => feature.properties.endpointRole)).toEqual(["boarding", null, "exit"])
    expect(points.map((feature) => feature.properties.name)).toEqual(["End", "Middle", "Start"])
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

  it("counts and renders source-mode segments on travel activities without fabricated endpoints", () => {
    const sourceOnly = { ...missing, id: "source-walk", kind: "walk" as const, mode: "walk" as const, fromPlaceId: null, toPlaceId: null }
    const sourced = { ...first, id: "sourced-walk", kind: "walk" as const, mode: "walk" as const, fromPlaceId: null, toPlaceId: null, geometryQuality: "reference" as const }
    const activity = { id: "source-activity", status: "planned", kind: "transport", segments: [sourceOnly, sourced] } as Activity
    const sourceDay = { ...day, legs: [], activities: [activity] }
    expect(routeGeometryCoverage([sourceDay])).toEqual({ total: 2, verified: 0, reference: 1, schematic: 0, mapped: 1, unknown: 1 })
    const features = buildMapRouteFeatures([sourceDay], null, null).features
    expect(features).toHaveLength(1)
    expect(features[0].properties).toMatchObject({ activityId: "source-activity", segmentId: "sourced-walk", mode: "walk" })
  })
})
