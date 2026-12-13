import { describe, expect, it } from "vitest"
import {
  applyLocalRouteReferencePackage,
  localRouteReferencePackageSchema,
  parseLocalRouteReferencePackage,
} from "../src/domain/local-route-references"
import { importMarkdownItinerary } from "../src/domain/markdown-import"
import type { Place, Scenario } from "../src/domain/model"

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
  coordinates: [
    [10, 10] as [number, number],
    [10.01, 10.01] as [number, number],
  ],
  geometryDistanceKm: 1.2,
  geometryDurationMinutes: 16,
  endpointSnapMeters: { from: 18, to: 24 },
  endpointSources: {
    from: {
      kind: "unique_exact_osm_node_name_match_not_entrance" as const,
      osmNodeId: "101",
      osmVersion: 1,
      osmTimestamp: "2026-01-01T00:00:00Z",
      matchedNameTag: "name:en",
    },
    to: {
      kind: "package_sourced_point" as const,
      coordinateStatus: "sourced_representative_point",
    },
  },
}

function mutableScenario(overrides: Partial<Scenario> = {}): Scenario {
  return {
    id: "working:trip",
    name: "Working plan",
    parentScenarioId: "baseline:trip",
    createdAt: "2026-12-01T00:00:00.000Z",
    immutable: false,
    days: [
      {
        id: "day:2026-05-10",
        date: "2026-05-10",
        label: "Day 2",
        startTime: null,
        endTime: null,
        protectedWindows: [],
        lastDeparture: null,
        activities: [],
        legs: [
          {
            id: "route-four:2026-05-10:4",
            fromActivityId: "activity-a",
            toActivityId: "activity-b",
            mode: "walk",
            label: "A → B",
            segments: [
              {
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
              },
            ],
            geometryQuality: "unknown",
            branchKind: "main",
            continuityGroup: null,
            reconnectRequired: true,
            legacySource: { sourceRouteId: "route-four", sourceRouteIndex: 4 },
          },
        ],
      },
    ],
    edits: [],
    ...overrides,
  }
}

const bundle = localRouteReferencePackageSchema.parse({
  schema: "fieldtrip-local-route-references/v1",
  source,
  references: [reference],
})

describe("local route reference imports", () => {
  it("validates a bounded source-backed reference package", () => {
    expect(
      parseLocalRouteReferencePackage(
        JSON.stringify({
          schema: "fieldtrip-local-route-references/v1",
          source,
          references: [reference],
        })
      )
    ).toEqual(bundle)
    expect(() => parseLocalRouteReferencePackage("not json")).toThrow(
      "not valid JSON"
    )
    expect(() =>
      parseLocalRouteReferencePackage(
        JSON.stringify({
          schema: "fieldtrip-local-route-references/v1",
          source: { ...source, pbfSha256: "private" },
          references: [reference],
        })
      )
    ).toThrow()
  })

  it("rejects unselected lodging endpoints and transit geometry without a qualified route relation", () => {
    const withUnselectedHotel = {
      ...reference,
      endpointSources: {
        ...reference.endpointSources,
        from: {
          ...reference.endpointSources.from,
          placeCoordinateStatus: "hotel_unselected",
        },
      },
    }
    expect(
      localRouteReferencePackageSchema.safeParse({
        schema: "fieldtrip-local-route-references/v1",
        source,
        references: [withUnselectedHotel],
      }).success
    ).toBe(false)

    const transitGeometry = {
      ...reference,
      mode: "bus",
      geometryModel: "transit",
      endpointSources: {
        from: {
          kind: "osm_route_relation_stop",
          osmNodeId: "501",
          routeRelationId: "relation-1",
        },
        to: {
          kind: "osm_route_relation_stop",
          osmNodeId: "502",
          routeRelationId: "relation-1",
        },
      },
    }
    expect(
      localRouteReferencePackageSchema.safeParse({
        schema: "fieldtrip-local-route-references/v1",
        source: { ...source, profile: "mixed" },
        references: [transitGeometry],
      }).success
    ).toBe(false)
    expect(
      localRouteReferencePackageSchema.safeParse({
        schema: "fieldtrip-local-route-references/v1",
        source: { ...source, profile: "pedestrian" },
        references: [
          {
            ...transitGeometry,
            routeRelation: {
              id: "relation-1",
              name: "Line",
              ref: null,
              operator: "Operator",
              routeType: "bus",
              directionInItinerary: "forward",
              orderedStops: ["501", "502"],
              sourceUrl: "https://example.com/route",
            },
          },
        ],
      }).success
    ).toBe(false)
  })

  it("accepts a directionally matched OSM transport way and preserves its provenance on import", () => {
    const wayReference = {
      ...reference,
      mode: "ropeway" as const,
      geometryModel: "transit" as const,
      geometryDistanceKm: 0.679,
      geometryDurationMinutes: null,
      endpointSources: {
        from: {
          kind: "osm_transit_way_endpoint" as const,
          osmNodeId: "2657682503",
          osmWayId: "260292982",
          wayEndpointRole: "end" as const,
          osmTimestamp: "2026-04-03T23:32:32Z",
        },
        to: {
          kind: "osm_transit_way_endpoint" as const,
          osmNodeId: "2657682502",
          osmWayId: "260292982",
          wayEndpointRole: "start" as const,
          osmTimestamp: "2026-04-03T23:32:32Z",
        },
      },
      routeWay: {
        id: "260292982",
        version: 3,
        timestamp: "2026-04-03T23:32:32Z",
        name: "Sightseeing Ropeway",
        routeType: "aerialway=cable_car",
        directionInItinerary: "reverse",
        orderedNodes: ["2657682502", "2657682503"],
        sourceUrl: "https://www.openstreetmap.org/way/260292982",
      },
      guidance: {
        boardAt: "Lower terminal",
        exitAt: "Upper terminal",
        note: "The pinned source contains a named aerialway way; geometry is reference only.",
        observedAt: "2026-12-07T00:00:00Z",
        operatorPolicy: null,
        sourceName: "Ropeway operator access guide",
        sourceUrl: "https://example.com/operator-access",
      },
    }
    const transitSource = { ...source, profile: "mixed" as const }
    const parsed = localRouteReferencePackageSchema.safeParse({
      schema: "fieldtrip-local-route-references/v1",
      source: transitSource,
      references: [wayReference],
    })
    expect(parsed.success).toBe(true)

    const wrongDirection = {
      ...wayReference,
      endpointSources: {
        ...wayReference.endpointSources,
        from: wayReference.endpointSources.to,
      },
    }
    expect(
      localRouteReferencePackageSchema.safeParse({
        schema: "fieldtrip-local-route-references/v1",
        source: transitSource,
        references: [wrongDirection],
      }).success
    ).toBe(false)

    const scenario = mutableScenario()
    const segment = scenario.days[0].legs[0].segments[0]
    segment.mode = "ropeway"
    segment.kind = "ride"
    segment.note =
      "Preserve the itinerary. [Local route guidance: Older extract says no line geometry is available.]"
    segment.routeGuidanceSourceUrl = wayReference.guidance.sourceUrl
    segment.routeGuidanceSourceRevision = [
      source.pbfSha256,
      source.routingGraphManifestSha256,
      source.routingEngine,
      "mixed",
    ].join(":")
    scenario.days[0].legs[0].mode = "ropeway"
    const result = applyLocalRouteReferencePackage(
      scenario,
      localRouteReferencePackageSchema.parse({
        schema: "fieldtrip-local-route-references/v1",
        source: transitSource,
        references: [wayReference],
      })
    )
    const saved = result.scenario.days[0].legs[0].segments[0]
    expect(result.added).toBe(1)
    expect(saved).toMatchObject({
      geometryQuality: "reference",
      geometrySourceName: "OpenStreetMap transport way",
      geometrySourceUrl: "https://www.openstreetmap.org/way/260292982",
      geometryDurationMinutes: null,
      routeWay: wayReference.routeWay,
    })
    expect(saved.note).toContain(wayReference.guidance.note)
    expect(saved.note).not.toContain("Older extract says no line geometry")
  })

  it("imports source-route stop coordinates without treating them as journey-segment stops", () => {
    const stops = [
      { id: "osm-node:501", sequence: 1, name: "Synthetic Origin", coordinate: [10, 10] as [number, number], coordinateQuality: "reference" as const, sourceUrl: "https://www.openstreetmap.org/node/501", sourceName: "OpenStreetMap stop/platform node", sourceRevision: "v2 · 2026-01-01T00:00:00Z", attribution: "© OpenStreetMap contributors", license: "ODbL 1.0" },
      { id: "osm-node:502", sequence: 2, name: "Synthetic Destination", coordinate: [10.01, 10.01] as [number, number], coordinateQuality: "reference" as const, sourceUrl: "https://www.openstreetmap.org/node/502", sourceName: "OpenStreetMap stop/platform node", sourceRevision: "v3 · 2026-01-01T00:00:00Z", attribution: "© OpenStreetMap contributors", license: "ODbL 1.0" },
      { id: "ambiguous-name-1", sequence: 3, name: "Synthetic Intermediate Stop", coordinate: null, coordinateQuality: "unknown" as const, sourceUrl: null, sourceName: "Ambiguous exact-name match · 2 candidates · not plotted", sourceRevision: null, attribution: null, license: null },
    ]
    const relationReference = {
      ...reference,
      mode: "rail" as const,
      geometryModel: "transit" as const,
      geometryDurationMinutes: null,
      endpointSources: {
        from: { kind: "osm_route_relation_stop" as const, osmNodeId: "501", routeRelationId: "relation:synthetic" },
        to: { kind: "osm_route_relation_stop" as const, osmNodeId: "502", routeRelationId: "relation:synthetic" },
      },
      routeRelation: {
        id: "relation:synthetic", name: "Synthetic line", ref: null, operator: "Synthetic operator", routeType: "train",
        directionInItinerary: "forward", orderedStops: ["Synthetic Origin", "Synthetic Destination", "Synthetic Intermediate Stop"], transitStops: stops,
        sourceUrl: "https://www.openstreetmap.org/relation/9001",
      },
    }
    const transitBundle = localRouteReferencePackageSchema.parse({
      schema: "fieldtrip-local-route-references/v1",
      source: { ...source, profile: "mixed" },
      references: [relationReference],
    })
    const scenario = mutableScenario()
    scenario.days[0].legs[0].mode = "rail"
    scenario.days[0].legs[0].segments[0].mode = "rail"
    const result = applyLocalRouteReferencePackage(scenario, transitBundle)
    expect(result.added).toBe(1)
    expect(result.scenario.days[0].legs[0].segments[0].routeRelation?.transitStops).toEqual(stops)
    expect(result.scenario.days[0].legs[0].segments[0].transitStops).toBeUndefined()
    expect(result.scenario.days[0].legs[0].segments[0].routeRelation?.journeyStopRange).toEqual({ fromStopId: "osm-node:501", toStopId: "osm-node:502" })
  })

  it("applies only to the exact walk segment and preserves all schedule and service facts", () => {
    const scenario = mutableScenario()
    const before = structuredClone(scenario)
    const result = applyLocalRouteReferencePackage(scenario, bundle)
    const saved = result.scenario.days[0].legs[0].segments[0]

    expect(result.added).toBe(1)
    expect(result.scenario.edits).toHaveLength(1)
    expect(result.scenario.edits[0].before).toMatchObject({
      geometryEndpointSnapMeters: null,
    })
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
    expect(result.scenario.days[0].legs[0]).toMatchObject({
      geometryQuality: "reference",
      reconnectRequired: false,
    })
  })

  it("keeps an explicitly undirected route reference marked for reconnection", () => {
    const undirectedBundle = localRouteReferencePackageSchema.parse({
      ...bundle,
      references: [{ ...reference, geometryDirection: "unknown" }],
    })
    const result = applyLocalRouteReferencePackage(mutableScenario(), undirectedBundle)
    const savedLeg = result.scenario.days[0].legs[0]

    expect(savedLeg.segments[0]).toMatchObject({
      geometryQuality: "reference",
      geometryDirection: "unknown",
    })
    expect(savedLeg.reconnectRequired).toBe(true)
  })

  it("rejects a source trace that does not reach the known place endpoints", () => {
    const places: Place[] = [
      { id: "place-a", name: "Origin", localName: null, coordinate: [0, 0], coordinateKind: "facility_proxy", address: null, sourceUrl: null, evidence: [], familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null }, photoIds: [] },
      { id: "place-b", name: "Destination", localName: null, coordinate: [0.01, 0.01], coordinateKind: "representative_point", address: null, sourceUrl: null, evidence: [], familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null }, photoIds: [] },
    ]
    const result = applyLocalRouteReferencePackage(mutableScenario(), bundle, places)
    const segment = result.scenario.days[0].legs[0].segments[0]

    expect(result.added).toBe(0)
    expect(result.unmatched).toBe(0)
    expect(result.geometryRejected).toBe(1)
    expect(result.schematicAdded).toBe(0)
    expect(segment.geometry).toBeNull()
    expect(segment.geometryQuality).toBe("unknown")
  })

  it("counts replacing existing route guidance as refreshed rather than newly added", () => {
    const guidance = {
      boardAt: "Sourced origin stop",
      exitAt: "Sourced destination stop",
      note: "Operator access details checked.",
      observedAt: "2026-12-12",
      sourceName: "Synthetic operator guidance",
      sourceUrl: "https://example.com/operator-guidance",
      operatorPolicy: "Follow posted operator instructions.",
    }
    const guidanceBundle = localRouteReferencePackageSchema.parse({
      ...bundle,
      references: [{ ...reference, guidance }],
    })
    const scenario = mutableScenario()
    const existing = scenario.days[0].legs[0].segments[0]
    existing.routeGuidanceSourceUrl = "https://example.com/older-guidance"
    existing.routeGuidanceSourceName = "Older operator guidance"
    existing.routeGuidanceObservedAt = "2026-12-01"
    existing.routeGuidanceSourceRevision = "older-source-revision"

    const result = applyLocalRouteReferencePackage(scenario, guidanceBundle)

    expect(result.guidanceAdded).toBe(0)
    expect(result.guidanceUpdated).toBe(1)
    expect(result.scenario.days[0].legs[0].segments[0].routeGuidanceSourceUrl).toBe(guidance.sourceUrl)
  })

  it("prefers directed sourced transit stops to surrounding places and draws only a schematic when the trace misses those stops", () => {
    const places: Place[] = [
      { id: "place-a", name: "Origin", localName: null, coordinate: [0, 0], coordinateKind: "facility_proxy", address: null, sourceUrl: null, evidence: [], familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null }, photoIds: [] },
      { id: "place-b", name: "Destination", localName: null, coordinate: [0.01, 0.01], coordinateKind: "representative_point", address: null, sourceUrl: null, evidence: [], familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null }, photoIds: [] },
    ]
    const referenceWithStopEvidence = {
      ...reference,
      mode: "metro" as const,
      geometryDirection: "forward" as const,
      geometryModel: "transit" as const,
      endpointSources: {
        from: { kind: "osm_route_relation_stop" as const, osmNodeId: "101", routeRelationId: "relation:synthetic" },
        to: { kind: "osm_route_relation_stop" as const, osmNodeId: "102", routeRelationId: "relation:synthetic" },
      },
      routeRelation: {
        id: "relation:synthetic", name: "Synthetic metro", ref: null, operator: "Synthetic operator", routeType: "subway",
        directionInItinerary: "forward", orderedStops: ["Synthetic Origin", "Synthetic Destination"],
        transitStops: [
          { id: "osm-node:101", sequence: 1, name: "Synthetic Origin", localName: null, coordinate: [10, 10], coordinateQuality: "reference" as const, sourceUrl: "https://www.openstreetmap.org/node/101", sourceName: "OpenStreetMap stop", sourceRevision: "test-only", attribution: "© OpenStreetMap contributors", license: "ODbL 1.0" },
          { id: "osm-node:102", sequence: 2, name: "Synthetic Destination", localName: null, coordinate: [10.01, 10.01], coordinateQuality: "reference" as const, sourceUrl: "https://www.openstreetmap.org/node/102", sourceName: "OpenStreetMap stop", sourceRevision: "test-only", attribution: "© OpenStreetMap contributors", license: "ODbL 1.0" },
        ],
        sourceUrl: "https://www.openstreetmap.org/relation/9001",
      },
      guidance: { boardAt: "Synthetic Origin", exitAt: "Synthetic Destination", note: "Access portions are not included.", observedAt: "2026-12-12", sourceName: "Synthetic operator guidance", sourceUrl: "https://example.org/guidance", operatorPolicy: null },
    }
    const metroBundle = localRouteReferencePackageSchema.parse({ schema: "fieldtrip-local-route-references/v1", source: { ...source, profile: "mixed" }, references: [referenceWithStopEvidence] })
    const scenario = mutableScenario()
    scenario.days[0].legs[0].mode = "metro"
    scenario.days[0].legs[0].segments[0].mode = "metro"
    const result = applyLocalRouteReferencePackage(scenario, metroBundle, places)
    const segment = result.scenario.days[0].legs[0].segments[0]

    expect(result.added).toBe(1)
    expect(result.unmatched).toBe(0)
    expect(result.geometryRejected).toBe(0)
    expect(result.schematicAdded).toBe(0)
    expect(result.routeDetailsAdded).toBe(1)
    expect(result.guidanceAdded).toBe(1)
    expect(result.guidanceUpdated).toBe(0)
    expect(segment.geometry).toEqual([[10, 10], [10.01, 10.01]])
    expect(segment.geometryQuality).toBe("reference")
    expect(segment.geometrySourceModel).toBe("transit")
    expect(segment.geometryDistanceKm).toBe(1.2)
    expect(segment.geometryDurationMinutes).toBe(16)
    expect(segment.geometryEndpointSnapMeters).toEqual({ from: 18, to: 24 })
    expect(segment.routeRelation?.journeyStopRange).toEqual({ fromStopId: "osm-node:101", toStopId: "osm-node:102" })
    expect(segment.boardAt).toBe("Synthetic Origin")
    expect(segment.exitAt).toBe("Synthetic Destination")

    const reapplied = applyLocalRouteReferencePackage(result.scenario, metroBundle, places)
    expect(reapplied.schematicAdded).toBe(0)
    expect(reapplied.geometryRejected).toBe(0)
    expect(reapplied.added).toBe(0)
    expect(reapplied.updated).toBe(0)
    expect(reapplied.scenario.days[0].legs[0].segments[0].geometry).toEqual([[10, 10], [10.01, 10.01]])

    const pathMissingStops = localRouteReferencePackageSchema.parse({
      ...metroBundle,
      references: [{
        ...referenceWithStopEvidence,
        coordinates: [[20, 20], [20.01, 20.01]],
      }],
    })
    const fallbackScenario = mutableScenario()
    fallbackScenario.days[0].legs[0].mode = "metro"
    fallbackScenario.days[0].legs[0].segments[0].mode = "metro"
    const fallback = applyLocalRouteReferencePackage(fallbackScenario, pathMissingStops, places)
    const fallbackSegment = fallback.scenario.days[0].legs[0].segments[0]
    expect(fallback.geometryRejected).toBe(1)
    expect(fallback.schematicAdded).toBe(1)
    expect(fallbackSegment.geometryQuality).toBe("schematic")
    expect(fallbackSegment.geometry).toEqual([[10, 10], [10.01, 10.01]])
    expect(fallbackSegment.geometryDistanceKm).toBeNull()
    expect(fallbackSegment.geometryDurationMinutes).toBeNull()
  })

  it("leaves a verified route protected and reports a nonmatching route without changing the scenario", () => {
    const scenario = mutableScenario()
    scenario.days[0].legs[0].segments[0].geometryQuality = "verified"
    const protectedResult = applyLocalRouteReferencePackage(scenario, bundle)
    expect(protectedResult.protected).toBe(1)
    expect(protectedResult.added).toBe(0)
    expect(
      protectedResult.scenario.days[0].legs[0].segments[0].geometry
    ).toBeNull()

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
    expect(() =>
      applyLocalRouteReferencePackage(
        mutableScenario({ immutable: true }),
        bundle
      )
    ).toThrow("working scenario")
  })

  it("matches a unique endpoint pair after source route identity and order change", () => {
    const scenario = mutableScenario()
    const leg = scenario.days[0].legs[0]
    leg.legacySource = {
      sourceRouteId: "new-source-route-id",
      sourceRouteIndex: 12,
    }
    const result = applyLocalRouteReferencePackage(scenario, bundle)
    expect(result.added).toBe(1)
    expect(result.unmatched).toBe(0)
    expect(result.scenario.days[0].legs[0].segments[0].geometry).toEqual(
      reference.coordinates
    )
  })

  it("matches a stable source route and exact walk endpoints when a prior import used a different route index", () => {
    const scenario = mutableScenario()
    scenario.days[0].legs[0].legacySource = {
      sourceRouteId: "route-four",
      sourceRouteIndex: 19,
    }

    const result = applyLocalRouteReferencePackage(scenario, bundle)

    expect(result).toMatchObject({ added: 1, unmatched: 0 })
    expect(result.scenario.days[0].legs[0].segments[0].geometry).toEqual(
      reference.coordinates
    )
  })

  it("matches a uniquely identified walk when a later import changed its route ID", () => {
    const scenario = mutableScenario()
    scenario.days[0].legs[0].legacySource = {
      sourceRouteId: "revised-route-id",
      sourceRouteIndex: 19,
    }

    const result = applyLocalRouteReferencePackage(scenario, bundle)

    expect(result).toMatchObject({ added: 1, unmatched: 0 })
    expect(result.scenario.days[0].legs[0].segments[0].geometry).toEqual(
      reference.coordinates
    )
  })

  it("applies route references to imported itinerary activity segments", () => {
    const trip = importMarkdownItinerary(
      `# Family city walk\n\n| Day | Window | Mode | Activity | Priority |\n| --- | --- | --- | --- | --- |\n| 1 May 10 | 09:00–09:20 | walk | Central Station → Riverside Museum | P1 |`,
      {
        name: "Family city walk",
        firstDate: "2030-05-10",
        timezone: "America/Los_Angeles",
      }
    )
    const scenario = structuredClone(trip.scenarios[0])
    scenario.immutable = false
    const activity = scenario.days[0].activities[0]
    const identity = activity.legacySource as {
      sourceRouteId: string
      sourceRouteIndex: number
    }
    const routeBundle = localRouteReferencePackageSchema.parse({
      schema: "fieldtrip-local-route-references/v1",
      source,
      references: [
        {
          ...reference,
          date: scenario.days[0].date,
          sourceRouteId: identity.sourceRouteId,
          sourceRouteIndex: identity.sourceRouteIndex,
          fromPlaceId: trip.places.find(
            (place) => place.name === "Central Station"
          )!.id,
          toPlaceId: trip.places.find(
            (place) => place.name === "Riverside Museum"
          )!.id,
        },
      ],
    })

    const result = applyLocalRouteReferencePackage(scenario, routeBundle)

    expect(result).toMatchObject({ added: 1, unmatched: 0 })
    expect(result.scenario.days[0].activities[0].segments?.[0]).toMatchObject({
      geometry: reference.coordinates,
      geometryQuality: "reference",
      geometryDirection: "forward",
      durationMinutes: null,
      durationStatus: "unknown",
    })
    expect(result.scenario.edits[0].activityId).toBe(activity.id)
    expect(
      trip.scenarios[0].days[0].activities[0].segments?.[0].geometry
    ).toBeNull()
  })

  it("does not guess when changed route IDs leave duplicate endpoint matches", () => {
    const scenario = mutableScenario()
    scenario.days[0].legs[0].legacySource = {
      sourceRouteId: "changed-route-a",
      sourceRouteIndex: 19,
    }
    const duplicate = structuredClone(scenario.days[0].legs[0])
    duplicate.id = "duplicate-route"
    duplicate.legacySource = {
      sourceRouteId: "changed-route-b",
      sourceRouteIndex: 20,
    }
    scenario.days[0].legs.push(duplicate)

    const result = applyLocalRouteReferencePackage(scenario, bundle)

    expect(result).toMatchObject({ added: 0, unmatched: 1 })
    expect(result.scenario.edits).toHaveLength(0)
  })

  it("refreshes the same source when the routing graph revision changes", () => {
    const first = applyLocalRouteReferencePackage(mutableScenario(), bundle)
    const updatedBundle = localRouteReferencePackageSchema.parse({
      ...bundle,
      source: { ...source, pbfSha256: "c".repeat(64) },
      references: [
        {
          ...reference,
          coordinates: [
            [10.1, 10.1],
            [10.11, 10.11],
          ],
        },
      ],
    })
    const refreshed = applyLocalRouteReferencePackage(
      first.scenario,
      updatedBundle
    )
    expect(refreshed.added).toBe(0)
    expect(refreshed.updated).toBe(1)
    expect(refreshed.scenario.days[0].legs[0].segments[0].geometry).toEqual([
      [10.1, 10.1],
      [10.11, 10.11],
    ])
    expect(refreshed.scenario.edits.at(-1)?.reason).toContain(
      "newer routing graph"
    )
    const reapplied = applyLocalRouteReferencePackage(
      refreshed.scenario,
      updatedBundle
    )
    expect(reapplied.updated).toBe(0)
    expect(reapplied.alreadyApplied).toBe(1)
  })
})
