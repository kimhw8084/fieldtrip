import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { attachMlitRailCorridorReference, findMlitRailDayRouteCandidates, findMlitRailRouteCandidates, MLIT_HOKKAIDO_BOUNDARY_SOURCE_URL, MLIT_RAIL_ATTRIBUTION, MLIT_RAIL_LICENSE_URL, MLIT_RAIL_SOURCE_URL, mlitRailCandidateMatchesSegmentEndpoints, mlitRailSegmentEndpointNamePairs, mlitStationPlaceId, normalizeMlitStationName, type MlitRailNetwork } from "../src/domain/mlit-rail"
import type { Activity, Place, RouteLeg, Segment } from "../src/domain/model"

const fixture: MlitRailNetwork = {
  source: "fixture", sourceUrl: "https://example.org/source", attribution: "Fixture attribution", license: "CC BY 4.0", licenseUrl: "https://example.org/license",
  archiveSha256: "a".repeat(64), releaseThrough: "2025-12-31", accessedAt: "2026-11-29", processing: "test",
  sections: [
    { category: "11", line: "North Line", operator: "Rail Co", coordinates: [[141.0, 43.0], [141.01, 43.0], [141.02, 43.01]] },
    { category: "11", line: "South Line", operator: "Rail Co", coordinates: [[141.0, 43.0], [141.01, 43.01], [141.02, 43.01]] },
    { category: "16", line: "City Subway", operator: "City", coordinates: [[141.0, 43.0], [141.01, 43.0]] },
  ],
  stations: [
    { category: "11", line: "North Line", operator: "Rail Co", name: "北駅", code: "N1", coordinates: [[141.0, 43.0]] },
    { category: "11", line: "North Line", operator: "Rail Co", name: "南駅", code: "N2", coordinates: [[141.02, 43.01]] },
    { category: "11", line: "South Line", operator: "Rail Co", name: "北駅", code: "S1", coordinates: [[141.0, 43.0]] },
    { category: "11", line: "South Line", operator: "Rail Co", name: "南駅", code: "S2", coordinates: [[141.02, 43.01]] },
    { category: "16", line: "City Subway", operator: "City", name: "北駅", code: "M1", coordinates: [[141.0, 43.0]] },
    { category: "16", line: "City Subway", operator: "City", name: "南駅", code: "M2", coordinates: [[141.01, 43.0]] },
  ],
}

describe("official MLIT rail corridor matching", () => {
  it("normalizes Japanese station labels without fuzzy matching", () => {
    expect(normalizeMlitStationName(" 北　駅 ")).toBe("北")
    expect(normalizeMlitStationName("北駅前")).toBe("北駅前")
    expect(findMlitRailRouteCandidates(fixture, "北駅前", "南駅", "rail")).toMatchObject({ status: "none", reason: "station-name-unknown" })
  })

  it("does not attach a station corridor to a different surrounding activity place", () => {
    const station = { id: "station", name: "北駅", localName: "北駅" } as Place
    const venue = { id: "venue", name: "Museum", localName: "Museum" } as Place
    expect(mlitStationPlaceId("station", "北駅 · platform 1", [station, venue])).toBe("station")
    expect(mlitStationPlaceId("venue", "北駅", [station, venue])).toBeNull()
    expect(mlitStationPlaceId("venue", null, [station, venue])).toBe("venue")
  })

  it("revalidates the exact matched station pair when boarding notes use another language", () => {
    const result = findMlitRailRouteCandidates(fixture, "北駅", "南駅", "rail")
    if (result.status !== "matched") throw new Error("Expected fixture corridor candidates")
    const candidate = result.candidates.find((item) => item.routeName === "North Line")!
    const places = [
      { id: "north", name: "North Station", localName: "北駅" } as Place,
      { id: "south", name: "South Station", localName: "南駅" } as Place,
    ]
    const segment = {
      id: "rail", kind: "ride", mode: "rail", fromPlaceId: "north", toPlaceId: "south",
      departure: null, arrival: null, durationMinutes: null, durationStatus: "unknown", distanceKm: null, geometry: null,
      geometryQuality: "unknown", boardAt: "North Station · platform unconfirmed", exitAt: "South Station · platform unconfirmed",
      operatorPolicy: null, sourceUrl: null, sourceName: null, note: "",
    } as Segment

    const endpointPairs = mlitRailSegmentEndpointNamePairs(segment, places)
    expect(endpointPairs[0]).toEqual({ originName: "North Station", destinationName: "South Station" })
    expect(endpointPairs.at(-1)).toEqual({ originName: "北駅", destinationName: "南駅" })
    expect(mlitRailCandidateMatchesSegmentEndpoints(candidate, segment, places)).toBe(true)
    expect(mlitRailCandidateMatchesSegmentEndpoints({ ...candidate, originName: candidate.destinationName, destinationName: candidate.originName }, segment, places)).toBe(false)
  })

  it("requires a shared exact line and presents multiple valid corridors as choices", () => {
    const result = findMlitRailRouteCandidates(fixture, "北駅", "南駅", "rail")
    expect(result.status).toBe("matched")
    if (result.status !== "matched") return
    expect(result.candidates.map((candidate) => candidate.routeName).sort()).toEqual(["North Line", "South Line"])
    expect(result.candidates.every((candidate) => candidate.geometry.length >= 2 && candidate.distanceKm > 0)).toBe(true)
    const north = result.candidates.find((candidate) => candidate.routeName === "North Line")!
    expect(north.geometry[0]).toEqual([141.0, 43.0])
    expect(north.geometry.at(-1)).toEqual([141.02, 43.01])
  })

  it("adds corridor geometry without overwriting schedule, distance, stops, policy, or provenance", () => {
    const result = findMlitRailRouteCandidates(fixture, "北駅", "南駅", "rail")
    if (result.status !== "matched") throw new Error("Expected fixture corridor candidates")
    const candidate = result.candidates[0]
    const transitStops = [
      {
        id: "source-north", sequence: 1, name: "北駅", localName: "北駅", coordinate: [141.0, 43.0] as [number, number],
        coordinateQuality: "verified" as const, sourceUrl: "https://example.org/stops", sourceName: "Source stops", sourceRevision: "fixture-v1",
        attribution: null, license: null,
      },
      {
        id: "source-south", sequence: 2, name: "南駅", localName: "南駅", coordinate: [141.02, 43.01] as [number, number],
        coordinateQuality: "verified" as const, sourceUrl: "https://example.org/stops", sourceName: "Source stops", sourceRevision: "fixture-v1",
        attribution: null, license: null,
      },
    ]
    const existing: Segment = {
      id: "planned-ride", kind: "ride", mode: "rail", fromPlaceId: "north", toPlaceId: "south",
      departure: "09:12", arrival: "09:38", durationMinutes: 26, durationStatus: "reference", distanceKm: 24.8,
      geometry: null, geometryQuality: "unknown", boardAt: "Sapporo · platform 7", exitAt: "Otaru · main exit",
      operatorPolicy: "Stroller folded in rush hour", sourceUrl: "https://example.org/booking", sourceName: "Family reservation",
      routeRelation: {
        id: "source-route", name: "Source route", ref: null, operator: "Source operator", routeType: "rail", directionInItinerary: "forward",
        orderedStops: ["北駅", "南駅"], transitStops, journeyStopRange: { fromStopId: "source-north", toStopId: "source-south" },
        sourceUrl: "https://example.org/route",
      },
      transitStops, note: "Reserved seats for four.",
    }

    const attached = attachMlitRailCorridorReference(existing, { id: "mlit-id", fromPlaceId: "north", toPlaceId: "south", mode: "rail" }, candidate)

    expect(attached).toMatchObject({
      id: "planned-ride", departure: "09:12", arrival: "09:38", durationMinutes: 26, durationStatus: "reference", distanceKm: 24.8,
      boardAt: "Sapporo · platform 7", exitAt: "Otaru · main exit", operatorPolicy: "Stroller folded in rush hour",
      sourceUrl: "https://example.org/booking", sourceName: "Family reservation", geometryQuality: "reference",
      geometryDirection: "forward", geometrySourceUrl: candidate.sourceUrl, geometrySourceRevision: candidate.releaseThrough, geometryDistanceKm: candidate.distanceKm,
      geometryDurationMinutes: null, geometryEndpointSnapMeters: null,
    })
    expect(attached.note).toContain("Reserved seats for four.")
    expect(attached.note).toContain("Official rail corridor reference")
    expect(attached.routeRelation).toEqual(existing.routeRelation)
    expect(attached.transitStops).toEqual(transitStops)
  })

  it("keeps rail, subway and unsupported modes separate", () => {
    expect(findMlitRailRouteCandidates(fixture, "北駅", "南駅", "metro")).toMatchObject({ status: "matched" })
    expect(findMlitRailRouteCandidates(fixture, "北駅", "南駅", "bus")).toMatchObject({ status: "none", reason: "unsupported-mode" })
  })

  it("does not bridge disconnected sections or cross operators", () => {
    const disconnected: MlitRailNetwork = {
      ...fixture,
      sections: [{ category: "11", line: "North Line", operator: "Rail Co", coordinates: [[141.0, 43.0], [141.005, 43.0]] }],
      stations: fixture.stations.slice(0, 2),
    }
    expect(findMlitRailRouteCandidates(disconnected, "北駅", "南駅", "rail")).toMatchObject({ status: "none", reason: "no-connected-geometry" })
  })

  it("uses canonical places on linked activities when imported segment place references do not resolve", () => {
    const place = (id: string, localName: string, coordinate: [number, number]): Place => ({
      id, name: localName, localName, coordinate, address: null, sourceUrl: null, evidence: [],
      familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null }, photoIds: [],
    })
    const activity = (id: string, placeId: string, status: Activity["status"] = "planned"): Activity => ({
      id, placeId, title: id, localTitle: null, kind: "place", priority: "optional", status,
      targetStart: null, targetEnd: null, targetTimeText: null, timeStatus: "unknown", durationMinutes: null, delayMinutes: 0,
      fixed: false, fixedReason: null, openingWindow: null, dependencies: [], branchKind: "main", reason: "fixture", notes: "",
    })
    const leg: RouteLeg = {
      id: "source-rail", fromActivityId: "from", toActivityId: "to", mode: "rail", label: "Source rail leg",
      segments: [{
        id: "source-rail:segment", kind: "ride", mode: "rail", fromPlaceId: "source:north", toPlaceId: "source:south",
        departure: null, arrival: null, durationMinutes: null, durationStatus: "unknown", distanceKm: null, geometry: null,
        geometryQuality: "unknown", boardAt: null, exitAt: null, operatorPolicy: null, sourceUrl: null, sourceName: null, note: "",
      }],
      geometryQuality: "unknown", branchKind: "main", continuityGroup: null, reconnectRequired: false,
    }
    const places = [place("north", "北駅", [141.0, 43.0]), place("south", "南駅", [141.02, 43.01])]
    const day = { activities: [activity("from", "north"), activity("to", "south")], legs: [leg] }
    const matches = findMlitRailDayRouteCandidates(fixture, day, places)
    expect(matches.map((match) => match.candidate.routeName).sort()).toEqual(["North Line", "South Line"])
    expect(findMlitRailDayRouteCandidates(fixture, { ...day, activities: [activity("from", "north", "skipped"), activity("to", "south")] }, places)).toEqual([])
  })

  it("matches explicit segment station endpoints inside multimodal legs", () => {
    const place = (id: string, localName: string): Place => ({
      id, name: localName, localName, coordinate: null, address: null, sourceUrl: null, evidence: [],
      familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null }, photoIds: [],
    })
    const activity = (id: string, placeId: string): Activity => ({
      id, placeId, title: id, localTitle: null, kind: "place", priority: "core", status: "planned",
      targetStart: null, targetEnd: null, targetTimeText: null, timeStatus: "unknown", durationMinutes: null, delayMinutes: 0,
      fixed: false, fixedReason: null, openingWindow: null, dependencies: [], branchKind: "main", reason: "fixture", notes: "",
    })
    const places = [place("museum", "Museum"), place("hotel", "Hotel"), place("north", "北駅"), place("south", "南駅")]
    const railSegment: Segment = {
      id: "leg-rail-segment", kind: "ride", mode: "metro", fromPlaceId: "north", toPlaceId: "south",
      departure: null, arrival: null, durationMinutes: null, durationStatus: "unknown", distanceKm: null, geometry: null,
      geometryQuality: "unknown", boardAt: "北駅 · platform 2", exitAt: "南駅 · exit 4", operatorPolicy: null, sourceUrl: null, sourceName: null, note: "",
    }
    const leg: RouteLeg = {
      id: "mixed-leg", fromActivityId: "from", toActivityId: "to", mode: "metro", label: "Walk, subway and walk",
      segments: [
        { ...railSegment, id: "walk-segment", mode: "walk", kind: "walk", boardAt: null, exitAt: null },
        railSegment,
        { ...railSegment, id: "exit-walk-segment", mode: "walk", kind: "walk", boardAt: null, exitAt: null },
      ],
      geometryQuality: "unknown", branchKind: "main", continuityGroup: null, reconnectRequired: false,
    }
    const day = { activities: [activity("from", "museum"), activity("to", "hotel")], legs: [leg] }
    const matches = findMlitRailDayRouteCandidates(fixture, day, places)
    expect(matches).toHaveLength(1)
    expect(matches.every((match) => match.target.kind === "leg-segment" && match.target.segmentId === "leg-rail-segment")).toBe(true)
    expect(matches.every((match) => match.originName === "北駅" && match.destinationName === "南駅")).toBe(true)
  })

  it("matches qualified source stop ranges when explicit boarding and exit notes are not station names", () => {
    const places: Place[] = [
      { id: "museum", name: "Museum", localName: "Museum", coordinate: null, address: null, sourceUrl: null, evidence: [], familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null }, photoIds: [] },
      { id: "hotel", name: "Hotel", localName: "Hotel", coordinate: null, address: null, sourceUrl: null, evidence: [], familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null }, photoIds: [] },
    ]
    const stop = (id: string, sequence: number, name: string) => ({
      id, sequence, name, localName: null, coordinate: [141 + sequence * 0.001, 43] as [number, number], coordinateQuality: "verified" as const,
      sourceUrl: null, sourceName: "Synthetic stop source", sourceRevision: "test-only", attribution: null, license: null,
    })
    const segmentBase: Segment = {
      id: "unused", kind: "ride", mode: "metro", fromPlaceId: "museum", toPlaceId: "hotel",
      departure: null, arrival: null, durationMinutes: null, durationStatus: "unknown", distanceKm: null, geometry: null,
      geometryQuality: "unknown", boardAt: "Museum pickup point", exitAt: "Hotel entrance", operatorPolicy: null, sourceUrl: null, sourceName: null, note: "",
    }
    const stationStops = [stop("north", 1, "北駅"), stop("south", 2, "南駅")]
    const rangeSegment: Segment = {
      ...segmentBase, id: "range-segment",
      routeRelation: {
        id: "city-subway-route", name: "City Subway", ref: null, operator: "City", routeType: "metro", directionInItinerary: "unknown",
        orderedStops: ["北駅", "南駅"], transitStops: stationStops,
        journeyStopRange: { fromStopId: "north", toStopId: "south" }, sourceUrl: "https://example.org/subway",
      },
    }
    const orderedStopsSegment: Segment = { ...segmentBase, id: "ordered-stops-segment", transitStops: stationStops }
    const activity: Activity = {
      id: "transit", placeId: null, title: "Subway", localTitle: null, kind: "transport", priority: "core", status: "planned",
      targetStart: null, targetEnd: null, targetTimeText: null, timeStatus: "unknown", durationMinutes: null, delayMinutes: 0,
      fixed: false, fixedReason: null, openingWindow: null, dependencies: [], branchKind: "main", reason: "fixture", notes: "",
    }
    const leg: RouteLeg = {
      id: "subway-leg", fromActivityId: "transit", toActivityId: "transit", mode: "metro", label: "Subway",
      segments: [rangeSegment, orderedStopsSegment], geometryQuality: "unknown", branchKind: "main", continuityGroup: null, reconnectRequired: false,
    }

    const matches = findMlitRailDayRouteCandidates(fixture, { activities: [activity], legs: [leg] }, places)

    expect(matches).toHaveLength(2)
    expect(matches.every((match) => match.candidate.routeName === "City Subway")).toBe(true)
    expect(matches.every((match) => match.originName === "北駅" && match.destinationName === "南駅")).toBe(true)
    expect(matches.map((match) => match.target.kind === "leg-segment" ? match.target.segmentId : "").sort()).toEqual(["ordered-stops-segment", "range-segment"])
  })

  it("finds official corridors for imported activity-level rail segments", () => {
    const places: Place[] = [
      { id: "origin", name: "北駅", localName: "北駅", coordinate: null, address: null, sourceUrl: null, evidence: [], familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null }, photoIds: [] },
      { id: "destination", name: "南駅", localName: "南駅", coordinate: null, address: null, sourceUrl: null, evidence: [], familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null }, photoIds: [] },
    ]
    const activity: Activity = {
      id: "imported-rail", placeId: null, title: "Imported station transfer", localTitle: null, kind: "transport", priority: "core", status: "planned",
      targetStart: null, targetEnd: null, targetTimeText: null, timeStatus: "unknown", durationMinutes: null, delayMinutes: 0,
      fixed: false, fixedReason: null, openingWindow: null, dependencies: [], branchKind: "main", reason: "source", notes: "",
      segments: [{ id: "rail-source", kind: "ride", mode: "rail", fromPlaceId: "origin", toPlaceId: "destination", departure: "09:12", arrival: "09:38", durationMinutes: 26, durationStatus: "planned", distanceKm: null, geometry: null, geometryQuality: "unknown", boardAt: null, exitAt: null, operatorPolicy: null, sourceUrl: null, sourceName: null, note: "Source times retained." }],
    }
    const matches = findMlitRailDayRouteCandidates(fixture, { activities: [activity], legs: [] }, places)
    expect(matches).toHaveLength(2)
    expect(matches.map((match) => match.target)).toEqual([
      { kind: "activity-segment", activityId: "imported-rail", segmentId: "rail-source" },
      { kind: "activity-segment", activityId: "imported-rail", segmentId: "rail-source" },
    ])
    expect(matches.every((match) => match.legId === "activity-segment:imported-rail:rail-source")).toBe(true)
    expect(matches.every((match) => match.originName === "北駅" && match.destinationName === "南駅")).toBe(true)
    expect(activity.segments?.[0]).toMatchObject({ departure: "09:12", arrival: "09:38", durationMinutes: 26, geometry: null })
  })

  it("matches a sourced official regional corridor without implying service details", () => {
    const network = JSON.parse(readFileSync(new URL("../public/data/mlit-hokkaido-rail.json", import.meta.url), "utf8")) as MlitRailNetwork
    expect(network.archiveSha256).toBe("aaf76af133b2e771e538fabc4646d2e443dc1d5a67b221382a28d744e706cc9f")
    expect(network.regionBoundary?.archiveSha256).toBe("075eaa5ddd53689a4d2efb647fb85a8aed44d9a364d574402cb9208470254dc9")
    expect({ sourceUrl: network.sourceUrl, attribution: network.attribution, license: network.license, licenseUrl: network.licenseUrl, boundarySourceUrl: network.regionBoundary?.sourceUrl, boundaryLicense: network.regionBoundary?.license, boundaryLicenseUrl: network.regionBoundary?.licenseUrl }).toEqual({
      sourceUrl: MLIT_RAIL_SOURCE_URL,
      attribution: MLIT_RAIL_ATTRIBUTION,
      license: "CC BY 4.0",
      licenseUrl: MLIT_RAIL_LICENSE_URL,
      boundarySourceUrl: MLIT_HOKKAIDO_BOUNDARY_SOURCE_URL,
      boundaryLicense: "CC BY 4.0",
      boundaryLicenseUrl: MLIT_RAIL_LICENSE_URL,
    })
    expect(network.sections).toHaveLength(1090)
    expect(network.stations).toHaveLength(454)

    const asahikawaToBiei = findMlitRailRouteCandidates(network, "旭川駅", "美瑛駅", "rail")
    expect(asahikawaToBiei.status).toBe("matched")
    if (asahikawaToBiei.status === "matched") {
      expect(asahikawaToBiei.candidates).toHaveLength(1)
      expect(asahikawaToBiei.candidates[0].routeName).toBe("富良野線")
    }
  })

})
