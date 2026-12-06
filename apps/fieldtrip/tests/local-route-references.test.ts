import { describe, expect, it } from "vitest"
import { applyLocalRouteReferencePackage, localRouteReferencePackageSchema, parseLocalRouteReferencePackage } from "../src/domain/local-route-references"
import type { Scenario } from "../src/domain/model"

const source = {
  name: "Synthetic OSM extract · 2026-01-01T00:00:00Z",
  url: "https://example.com/maps/source",
  dataUrl: "https://example.com/maps/data.pbf",
  copyright: "© OpenStreetMap contributors",
  license: "ODbL-1.0",
  licenseUrl: "https://www.openstreetmap.org/copyright",
  osmReplicationTimestamp: "2026-01-01T00:00:00Z",
  pbfSha256: "a".repeat(64),
  routingGraphManifestSha256: "b".repeat(64),
  routingEngine: "Valhalla 3.9.3",
  profile: "pedestrian" as const,
  method: "Local only.",
  limits: "Walking shape reference only.",
}

const reference = {
  date: "2026-05-10",
  sourceRouteIndex: 4,
  sourceRouteId: "route-four",
  fromPlaceId: "place-a",
  toPlaceId: "place-b",
  mode: "walk" as const,
  geometryQuality: "reference" as const,
  geometryModel: "pedestrian" as const,
  coordinates: [[10, 10] as [number, number], [10.01, 10.01] as [number, number]],
  geometryDistanceKm: 1.2,
  geometryDurationMinutes: 16,
  endpointSnapMeters: { from: 18, to: 24 },
  endpointSources: {
    from: { kind: "unique_exact_osm_node_name_match_not_entrance" as const, osmNodeId: "101", osmVersion: 1, osmTimestamp: "2026-01-01T00:00:00Z", matchedNameTag: "name:en" },
    to: { kind: "package_sourced_point" as const, coordinateStatus: "sourced_representative_point" },
  },
}

function mutableScenario(overrides: Partial<Scenario> = {}): Scenario {
  return {
    id: "working:trip",
    name: "Working plan",
    parentScenarioId: "baseline:trip",
    createdAt: "2026-12-01T00:00:00.000Z",
    immutable: false,
    days: [{
      id: "day:2026-05-10",
      date: "2026-05-10",
      label: "Day 2",
      startTime: null,
      endTime: null,
      protectedWindows: [],
      lastDeparture: null,
      activities: [],
      legs: [{
        id: "route-four:2026-05-10:4",
        fromActivityId: "activity-a",
        toActivityId: "activity-b",
        mode: "walk",
        label: "A → B",
        segments: [{
          id: "route-four:2026-05-10:4:reference",
          kind: "walk",
          mode: "walk",
          fromPlaceId: "place-a",
          toPlaceId: "place-b",
          departure: "09:12",
          arrival: "09:28",
          durationMinutes: 16,
          durationStatus: "planned",
          distanceKm: null,
          geometry: null,
          geometryQuality: "unknown",
          boardAt: null,
          exitAt: null,
          operatorPolicy: null,
          sourceUrl: "https://itinerary.example/route",
          sourceName: "Itinerary route notes",
          note: "Preserve this timing and route note.",
        }],
        geometryQuality: "unknown",
        branchKind: "main",
        continuityGroup: null,
        reconnectRequired: true,
        legacySource: { sourceRouteId: "route-four", sourceRouteIndex: 4 },
      }],
    }],
    edits: [],
    ...overrides,
  }
}

const bundle = localRouteReferencePackageSchema.parse({ schema: "fieldtrip-local-route-references/v1", source, references: [reference] })

describe("local route reference imports", () => {
  it("validates a bounded source-backed reference package", () => {
    expect(parseLocalRouteReferencePackage(JSON.stringify({ schema: "fieldtrip-local-route-references/v1", source, references: [reference] }))).toEqual(bundle)
    expect(() => parseLocalRouteReferencePackage("not json")).toThrow("not valid JSON")
    expect(() => parseLocalRouteReferencePackage(JSON.stringify({ schema: "fieldtrip-local-route-references/v1", source: { ...source, pbfSha256: "private" }, references: [reference] }))).toThrow()
  })

  it("applies only to the exact walk segment and preserves all schedule and service facts", () => {
    const scenario = mutableScenario()
    const before = structuredClone(scenario)
    const result = applyLocalRouteReferencePackage(scenario, bundle)
    const saved = result.scenario.days[0].legs[0].segments[0]

    expect(result.added).toBe(1)
    expect(result.scenario.edits).toHaveLength(1)
    expect(result.scenario.edits[0].before).toMatchObject({ geometryEndpointSnapMeters: null })
    expect(result.scenario.edits[0].after).toMatchObject({
      sourceRouteId: "route-four",
      sourceRouteIndex: 4,
      endpointSnapMeters: { from: 18, to: 24 },
      endpointSources: reference.endpointSources,
    })
    expect(scenario).toEqual(before)
    expect(saved).toMatchObject({
      departure: "09:12",
      arrival: "09:28",
      durationMinutes: 16,
      durationStatus: "planned",
      distanceKm: null,
      sourceUrl: "https://itinerary.example/route",
      sourceName: "Itinerary route notes",
      note: "Preserve this timing and route note.",
      geometryQuality: "reference",
      geometrySourceUrl: source.url,
      geometrySourceName: source.name,
      geometrySourceModel: "pedestrian",
      geometryDistanceKm: 1.2,
      geometryDurationMinutes: 16,
      geometryEndpointSnapMeters: { from: 18, to: 24 },
    })
  })

  it("leaves a verified route protected and reports a nonmatching route without changing the scenario", () => {
    const scenario = mutableScenario()
    scenario.days[0].legs[0].segments[0].geometryQuality = "verified"
    const protectedResult = applyLocalRouteReferencePackage(scenario, bundle)
    expect(protectedResult.protected).toBe(1)
    expect(protectedResult.added).toBe(0)
    expect(protectedResult.scenario.days[0].legs[0].segments[0].geometry).toBeNull()

    const unmatched = mutableScenario()
    unmatched.days[0].date = "2026-05-11"
    const unmatchedResult = applyLocalRouteReferencePackage(unmatched, bundle)
    expect(unmatchedResult.unmatched).toBe(1)
    expect(unmatchedResult.scenario.edits).toHaveLength(0)
  })

  it("is idempotent and refuses to mutate an immutable baseline directly", () => {
    const first = applyLocalRouteReferencePackage(mutableScenario(), bundle)
    const second = applyLocalRouteReferencePackage(first.scenario, bundle)
    expect(second.added).toBe(0)
    expect(second.updated).toBe(0)
    expect(second.alreadyApplied).toBe(1)
    expect(second.scenario.edits).toHaveLength(1)
    expect(() => applyLocalRouteReferencePackage(mutableScenario({ immutable: true }), bundle)).toThrow("working scenario")
  })

  it("matches a unique endpoint pair after source route identity and order change", () => {
    const scenario = mutableScenario()
    const leg = scenario.days[0].legs[0]
    leg.legacySource = { sourceRouteId: "new-source-route-id", sourceRouteIndex: 12 }
    const result = applyLocalRouteReferencePackage(scenario, bundle)
    expect(result.added).toBe(1)
    expect(result.unmatched).toBe(0)
    expect(result.scenario.days[0].legs[0].segments[0].geometry).toEqual(reference.coordinates)
  })

  it("refreshes the same source when the routing graph revision changes", () => {
    const first = applyLocalRouteReferencePackage(mutableScenario(), bundle)
    const updatedBundle = localRouteReferencePackageSchema.parse({
      ...bundle,
      source: { ...source, pbfSha256: "c".repeat(64) },
      references: [{ ...reference, coordinates: [[10.1, 10.1], [10.11, 10.11]] }],
    })
    const refreshed = applyLocalRouteReferencePackage(first.scenario, updatedBundle)
    expect(refreshed.added).toBe(0)
    expect(refreshed.updated).toBe(1)
    expect(refreshed.scenario.days[0].legs[0].segments[0].geometry).toEqual([[10.1, 10.1], [10.11, 10.11]])
    expect(refreshed.scenario.edits.at(-1)?.reason).toContain("newer routing graph")
    const reapplied = applyLocalRouteReferencePackage(refreshed.scenario, updatedBundle)
    expect(reapplied.updated).toBe(0)
    expect(reapplied.alreadyApplied).toBe(1)
  })
})
