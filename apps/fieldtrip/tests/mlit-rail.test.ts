import { readFileSync } from "node:fs"
import { unzipSync, strFromU8 } from "fflate"
import { describe, expect, it } from "vitest"
import { findMlitRailDayRouteCandidates, findMlitRailRouteCandidates, MLIT_HOKKAIDO_BOUNDARY_SOURCE_URL, MLIT_RAIL_ATTRIBUTION, MLIT_RAIL_LICENSE_URL, MLIT_RAIL_SOURCE_URL, normalizeMlitStationName, type MlitRailNetwork } from "../src/domain/mlit-rail"
import type { Activity, Place, RouteLeg } from "../src/domain/model"
import { importHokkaidoTripZip } from "../src/domain/fieldtrip-interchange"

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

  it("matches the official Hokkaido-region archive, including corridors beyond Sapporo", () => {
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

    const airportToShinSapporo = findMlitRailRouteCandidates(network, "新千歳空港駅", "新札幌駅", "rail")
    expect(airportToShinSapporo.status).toBe("matched")
    if (airportToShinSapporo.status === "matched") {
      expect(airportToShinSapporo.candidates).toHaveLength(1)
      expect(airportToShinSapporo.candidates[0].routeName).toBe("千歳線")
      expect(airportToShinSapporo.candidates[0].distanceKm).toBeGreaterThan(35)
      expect(airportToShinSapporo.candidates[0].distanceKm).toBeLessThan(36)
    }

    const sapporoToOtaru = findMlitRailRouteCandidates(network, "札幌駅", "小樽駅", "rail")
    expect(sapporoToOtaru.status).toBe("matched")
    if (sapporoToOtaru.status === "matched") {
      expect(sapporoToOtaru.candidates).toHaveLength(1)
      expect(sapporoToOtaru.candidates[0].routeName).toBe("函館線")
      expect(sapporoToOtaru.candidates[0].distanceKm).toBeGreaterThan(33)
      expect(sapporoToOtaru.candidates[0].distanceKm).toBeLessThan(34)
    }

    const asahikawaToBiei = findMlitRailRouteCandidates(network, "旭川駅", "美瑛駅", "rail")
    expect(asahikawaToBiei.status).toBe("matched")
    if (asahikawaToBiei.status === "matched") {
      expect(asahikawaToBiei.candidates).toHaveLength(1)
      expect(asahikawaToBiei.candidates[0].routeName).toBe("富良野線")
    }
  })

  it.skipIf(!process.env.FIELDTRIP_HOKKAIDO_V11_PATH)("finds exactly three unique official rail corridors in the private Hokkaido V11 route list", () => {
    const network = JSON.parse(readFileSync(new URL("../public/data/mlit-hokkaido-rail.json", import.meta.url), "utf8")) as MlitRailNetwork
    const bytes = readFileSync(process.env.FIELDTRIP_HOKKAIDO_V11_PATH!)
    const archive = unzipSync(new Uint8Array(bytes))
    const places = JSON.parse(strFromU8(archive["places.json"])) as { id: string; name_ja: string }[]
    const routes = JSON.parse(strFromU8(archive["routes.json"])) as { id: string; from: string; to: string; mode: string }[]
    const privatePlaceLabels = new Map(places.map((place) => [place.id, place.name_ja]))
    const matched = routes.flatMap((route) => {
      const mode = route.mode === "jr" ? "rail" : route.mode === "metro" ? "metro" : null
      if (!mode) return []
      const result = findMlitRailRouteCandidates(network, privatePlaceLabels.get(route.from), privatePlaceLabels.get(route.to), mode)
      return result.status === "matched" && result.candidates.length === 1 ? [{ id: route.id, candidate: result.candidates[0] }] : []
    })
    expect(matched).toHaveLength(3)
    expect(new Set(matched.map((item) => item.candidate.routeName))).toEqual(new Set(["千歳線", "函館線"]))
    const importedTrip = importHokkaidoTripZip(bytes)
    const baseline = importedTrip.scenarios.find((scenario) => scenario.id === importedTrip.baseScenarioId)!
    const activities = baseline.days.flatMap((day) => day.activities)
    const dayMatches = baseline.days.flatMap((day) => findMlitRailDayRouteCandidates(network, day, importedTrip.places))
    const modeCounts = Object.fromEntries([...new Set(activities.map((activity) => activity.transport?.mode ?? "none"))].map((mode) => [mode, activities.filter((activity) => (activity.transport?.mode ?? "none") === mode).length]))
    const legCounts = Object.fromEntries([...new Set(baseline.days.flatMap((day) => day.legs.map((leg) => leg.mode)))].map((mode) => [mode, baseline.days.flatMap((day) => day.legs).filter((leg) => leg.mode === mode).length]))
    const importedRailCandidates = baseline.days.flatMap((day) => day.legs).flatMap((leg) => {
      if (leg.mode !== "rail" && leg.mode !== "metro") return []
      const segment = leg.segments[0]
      const from = importedTrip.places.find((place) => place.id === segment.fromPlaceId)
      const to = importedTrip.places.find((place) => place.id === segment.toPlaceId)
      const result = findMlitRailRouteCandidates(network, from?.localName ?? from?.name, to?.localName ?? to?.name, leg.mode)
      return result.status === "matched" && result.candidates.length === 1 ? [{ candidate: result.candidates[0], segment }] : []
    })
    expect(routes).toHaveLength(85)
    expect(activities).toHaveLength(133)
    expect(modeCounts).toMatchObject({ none: 50, rail: 7, walk: 63, bus: 6, metro: 3, ropeway: 2, shuttle: 2 })
    expect(legCounts).toMatchObject({ rail: 7, walk: 73, bus: 6, metro: 3, ropeway: 2, shuttle: 2 })
    expect(importedRailCandidates).toHaveLength(3)
    expect(dayMatches).toHaveLength(3)
    expect(new Set(dayMatches.map((match) => match.candidate.routeName))).toEqual(new Set(["千歳線", "函館線"]))
    expect(new Set(importedRailCandidates.map((item) => item.candidate.routeName))).toEqual(new Set(["千歳線", "函館線"]))
    expect(importedRailCandidates.every(({ segment }) => segment.geometry === null && segment.geometryQuality === "unknown" && segment.durationMinutes === null)).toBe(true)
  })
})
