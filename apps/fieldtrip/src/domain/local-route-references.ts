import { z } from "zod"
import type { Place, Scenario, Segment } from "./model"

const mapCoordinate = z.tuple([
  z.number().min(-180).max(180),
  z.number().min(-90).max(90),
])
const endpointSource = z
  .object({
    kind: z.enum([
      "package_sourced_point",
      "unique_exact_osm_node_name_match_not_entrance",
      "osm_route_relation_stop",
      "osm_transit_way_endpoint",
    ]),
    coordinateStatus: z.string().max(80).optional(),
    placeCoordinateStatus: z.string().max(80).optional(),
    osmNodeId: z
      .union([z.string().max(32), z.number().int().min(1)])
      .optional(),
    osmVersion: z.number().int().min(1).max(2_000_000_000).optional(),
    osmTimestamp: z.string().max(40).nullable().optional(),
    matchedNameTag: z.string().max(40).optional(),
    routeRelationId: z.string().max(80).optional(),
    routeStopRole: z.string().max(80).optional(),
    osmWayId: z.string().max(32).optional(),
    wayEndpointRole: z.enum(["start", "end"]).optional(),
  })
  .strict()
  .superRefine((source, context) => {
    if (source.placeCoordinateStatus === "hotel_unselected") {
      context.addIssue({
        code: "custom",
        path: ["placeCoordinateStatus"],
        message:
          "An unselected lodging candidate cannot be used as a route endpoint.",
      })
    }
    if (
      source.kind === "osm_route_relation_stop" &&
      (source.osmNodeId == null || !source.routeRelationId)
    ) {
      context.addIssue({
        code: "custom",
        message:
          "A transit endpoint must cite its exact OSM route stop node and relation.",
      })
    }
    if (
      source.kind === "osm_transit_way_endpoint" &&
      (source.osmNodeId == null || !source.osmWayId || !source.wayEndpointRole)
    ) {
      context.addIssue({
        code: "custom",
        message:
          "A transit-way endpoint must cite its exact OSM endpoint node, way, and endpoint role.",
      })
    }
  })

const routeRelation = z
  .object({
    id: z.string().min(1).max(160),
    name: z.string().max(500),
    ref: z.string().max(120).nullable(),
    operator: z.string().max(500),
    routeType: z.string().max(80),
    directionInItinerary: z.string().max(120),
    orderedStops: z.array(z.string().max(200)).max(200),
    transitStops: z.array(z.object({
      id: z.string().min(1).max(160),
      sequence: z.number().int().min(1).max(200),
      name: z.string().min(1).max(500),
      localName: z.string().max(500).nullable().optional(),
      coordinate: mapCoordinate.nullable(),
      coordinateQuality: z.enum(["verified", "reference", "unknown"]),
      sourceUrl: z.string().url().max(2048).nullable(),
      sourceName: z.string().max(240).nullable(),
      sourceRevision: z.string().max(512).nullable(),
      attribution: z.string().max(1000).nullable(),
      license: z.string().max(240).nullable(),
    }).strict()).max(200).optional(),
    sourceUrl: z.string().url().max(2048),
  })
  .strict()

const routeWay = z
  .object({
    id: z.string().min(1).max(160),
    version: z.number().int().min(1).max(2_000_000_000),
    timestamp: z.string().max(40),
    name: z.string().max(500),
    routeType: z.string().max(80),
    directionInItinerary: z.string().max(120),
    orderedNodes: z.array(z.string().max(32)).min(2).max(200),
    sourceUrl: z.string().url().max(2048),
  })
  .strict()

const routeGuidance = z
  .object({
    boardAt: z.string().max(1000).nullable(),
    exitAt: z.string().max(1000).nullable(),
    note: z.string().max(3000),
    observedAt: z.string().max(40),
    operatorPolicy: z.string().max(3000).nullable().optional(),
    sourceName: z.string().max(240),
    sourceUrl: z.string().url().max(2048),
  })
  .strict()

const routeReference = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    sourceRouteIndex: z.number().int().min(0).max(5000),
    sourceRouteId: z.string().min(1).max(160),
    fromPlaceId: z.string().min(1).max(160),
    toPlaceId: z.string().min(1).max(160),
    mode: z.enum([
      "walk",
      "rail",
      "metro",
      "bus",
      "ropeway",
      "shuttle",
      "ferry",
    ]),
    geometryQuality: z.literal("reference").nullable().optional(),
    geometryDirection: z.enum(["forward", "unknown"]).nullable().optional(),
    geometryModel: z.enum(["pedestrian", "transit"]).nullable().optional(),
    coordinates: z.array(mapCoordinate).min(2).max(100_000).optional(),
    geometryDistanceKm: z.number().min(0).max(100_000).nullable().optional(),
    geometryDurationMinutes: z.number().min(0).max(2880).nullable().optional(),
    endpointSnapMeters: z
      .object({
        from: z.number().min(0).max(120),
        to: z.number().min(0).max(120),
      })
      .optional(),
    endpointSources: z
      .object({ from: endpointSource, to: endpointSource })
      .optional(),
    routeRelation: routeRelation.nullable().optional(),
    routeWay: routeWay.nullable().optional(),
    guidance: routeGuidance.nullable().optional(),
  })
  .strict()
  .superRefine((reference, context) => {
    if (
      reference.coordinates &&
      (!reference.geometryQuality ||
        !reference.geometryModel ||
        !reference.endpointSnapMeters)
    ) {
      context.addIssue({
        code: "custom",
        message:
          "Route geometry requires quality, model, and endpoint snap evidence.",
      })
    }
    if (reference.coordinates && !reference.endpointSources) {
      context.addIssue({
        code: "custom",
        message: "Route geometry requires endpoint provenance.",
      })
    }
    if (!reference.coordinates && !reference.guidance) {
      context.addIssue({
        code: "custom",
        message: "A route reference needs geometry or sourced guidance.",
      })
    }
    if (
      reference.coordinates &&
      reference.geometryModel === "pedestrian" &&
      reference.mode !== "walk"
    ) {
      context.addIssue({
        code: "custom",
        path: ["geometryModel"],
        message:
          "Pedestrian geometry can only be attached to a walking segment.",
      })
    }
    if (reference.coordinates && reference.geometryModel === "transit") {
      const hasRouteRelation = Boolean(reference.routeRelation)
      const hasRouteWay = Boolean(reference.routeWay)
      if (reference.mode === "walk" || hasRouteRelation === hasRouteWay) {
        context.addIssue({
          code: "custom",
          path: ["routeRelation"],
          message:
            "Transit geometry requires a matching mode and exactly one qualified OSM route relation or network way.",
        })
      }
      if (
        hasRouteRelation &&
        reference.endpointSources &&
        [reference.endpointSources.from, reference.endpointSources.to].some(
          (endpoint) => endpoint.kind !== "osm_route_relation_stop"
        )
      ) {
        context.addIssue({
          code: "custom",
          path: ["endpointSources"],
          message:
            "Transit-relation geometry endpoints must be sourced route-relation stops.",
        })
      }
      if (
        hasRouteRelation &&
        reference.routeRelation &&
        reference.endpointSources &&
        [reference.endpointSources.from, reference.endpointSources.to].some(
          (endpoint) =>
            String(endpoint.routeRelationId ?? "") !==
            reference.routeRelation?.id
        )
      ) {
        context.addIssue({
          code: "custom",
          path: ["endpointSources"],
          message:
            "Transit geometry endpoint relations must match the cited route relation.",
        })
      }
      if (reference.routeWay && reference.endpointSources) {
        const { from, to } = reference.endpointSources
        const nodes = reference.routeWay.orderedNodes
        const fromNode = String(from.osmNodeId ?? "")
        const toNode = String(to.osmNodeId ?? "")
        const matchingEndpoints =
          from.kind === "osm_transit_way_endpoint" &&
          to.kind === "osm_transit_way_endpoint" &&
          from.osmWayId === reference.routeWay.id &&
          to.osmWayId === reference.routeWay.id &&
          ((from.wayEndpointRole === "start" &&
            to.wayEndpointRole === "end" &&
            fromNode === nodes[0] &&
            toNode === nodes[nodes.length - 1]) ||
            (from.wayEndpointRole === "end" &&
              to.wayEndpointRole === "start" &&
              fromNode === nodes[nodes.length - 1] &&
              toNode === nodes[0]))
        if (!matchingEndpoints)
          context.addIssue({
            code: "custom",
            path: ["endpointSources"],
            message:
              "Transit-way endpoint nodes and direction must match the cited OSM way.",
          })
      }
    }
  })

function exactTransitJourneyStopRange(reference: z.infer<typeof routeReference>) {
  const relation = reference.routeRelation
  const endpoints = reference.endpointSources
  if (!relation || !endpoints || endpoints.from.kind !== "osm_route_relation_stop" || endpoints.to.kind !== "osm_route_relation_stop") return null
  const stopForNode = (nodeId: string | number) => {
    const suffix = `/node/${String(nodeId)}`
    const matches = relation.transitStops?.filter((stop) => stop.sourceUrl?.split(/[?#]/u)[0]?.endsWith(suffix)) ?? []
    return matches.length === 1 ? matches[0] : null
  }
  const from = stopForNode(endpoints.from.osmNodeId!)
  const to = stopForNode(endpoints.to.osmNodeId!)
  if (!from || !to || from.id === to.id || !from.coordinate || !to.coordinate || from.coordinateQuality === "unknown" || to.coordinateQuality === "unknown") return null
  return { fromStopId: from.id, toStopId: to.id }
}

export const localRouteReferencePackageSchema = z
  .object({
    schema: z.literal("fieldtrip-local-route-references/v1"),
    source: z
      .object({
        name: z.string().min(1).max(240),
        url: z.string().url().max(2048),
        dataUrl: z.string().url().max(2048),
        copyright: z.string().min(1).max(240),
        license: z.string().min(1).max(80),
        licenseUrl: z.string().url().max(2048),
        osmReplicationTimestamp: z.string().max(40),
        pbfSha256: z.string().regex(/^[a-f0-9]{64}$/),
        routingGraphManifestSha256: z.string().regex(/^[a-f0-9]{64}$/),
        routingEngine: z.string().min(1).max(120),
        profile: z.enum(["pedestrian", "foot", "transit", "mixed"]),
        method: z.string().min(1).max(500),
        limits: z.string().min(1).max(1000),
      })
      .strict(),
    references: z.array(routeReference).max(1000),
    rejectedCounts: z
      .record(z.string().max(100), z.number().int().min(0))
      .optional(),
  })
  .strict()
  .superRefine((bundle, context) => {
    bundle.references.forEach((reference, index) => {
      if (
        ["pedestrian", "foot"].includes(bundle.source.profile) &&
        reference.mode !== "walk"
      ) {
        context.addIssue({
          code: "custom",
          path: ["references", index, "mode"],
          message: "A pedestrian-only package cannot contain transit guidance.",
        })
      }
      if (bundle.source.profile === "transit" && reference.mode === "walk") {
        context.addIssue({
          code: "custom",
          path: ["references", index, "mode"],
          message: "A transit-only package cannot contain walking geometry.",
        })
      }
    })
  })

export type LocalRouteReferencePackage = z.infer<
  typeof localRouteReferencePackageSchema
>

export interface AppliedLocalRouteReferences {
  scenario: Scenario
  added: number
  updated: number
  alreadyApplied: number
  unmatched: number
  protected: number
  guidanceAdded: number
  guidanceUpdated: number
  routeDetailsAdded: number
  geometryRejected: number
  schematicAdded: number
}

function sourceRouteIdentity(
  value: unknown
): { sourceRouteId: string; sourceRouteIndex: number } | null {
  if (!value || typeof value !== "object") return null
  const source = value as Record<string, unknown>
  if (
    typeof source.sourceRouteId !== "string" ||
    typeof source.sourceRouteIndex !== "number"
  )
    return null
  return {
    sourceRouteId: source.sourceRouteId,
    sourceRouteIndex: source.sourceRouteIndex,
  }
}

function sourceRouteId(value: unknown): string | null {
  if (!value || typeof value !== "object") return null
  const source = value as Record<string, unknown>
  return typeof source.sourceRouteId === "string" ? source.sourceRouteId : null
}

function coordinateGapMeters(left: [number, number], right: [number, number]) {
  const radians = Math.PI / 180
  const latitude1 = left[1] * radians
  const latitude2 = right[1] * radians
  const latitudeDelta = (right[1] - left[1]) * radians
  const longitudeDelta = (right[0] - left[0]) * radians
  const haversine = Math.min(1, Math.max(0,
    Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(latitude1) * Math.cos(latitude2) * Math.sin(longitudeDelta / 2) ** 2,
  ))
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine))
}

function referenceMatchesKnownPlaceEndpoints(
  reference: z.infer<typeof routeReference>,
  places: readonly Place[],
) {
  const coordinates = reference.coordinates
  if (!coordinates?.length) return true
  const explicitStopRange = reference.geometryModel === "transit" &&
      reference.geometryDirection !== "unknown"
    ? exactTransitJourneyStopRange(reference)
    : null
  if (explicitStopRange && reference.routeRelation?.transitStops) {
    const stops = reference.routeRelation.transitStops
    const from = stops.find((stop) => stop.id === explicitStopRange.fromStopId)
    const to = stops.find((stop) => stop.id === explicitStopRange.toStopId)
    if (from?.coordinate && to?.coordinate) {
      const first = coordinates[0]
      const last = coordinates.at(-1)!
      return coordinateGapMeters(first, from.coordinate) <= 120 &&
        coordinateGapMeters(last, to.coordinate) <= 120
    }
  }
  const from = places.find((place) => place.id === reference.fromPlaceId)?.coordinate ?? null
  const to = places.find((place) => place.id === reference.toPlaceId)?.coordinate ?? null
  if (!from && !to) return true

  const first = coordinates[0]
  const last = coordinates.at(-1)!
  const unknownDirection = reference.geometryDirection === "unknown"
  const startGap = from
    ? unknownDirection
      ? Math.min(coordinateGapMeters(first, from), coordinateGapMeters(last, from))
      : coordinateGapMeters(first, from)
    : 0
  const endGap = to
    ? unknownDirection
      ? Math.min(coordinateGapMeters(last, to), coordinateGapMeters(first, to))
      : coordinateGapMeters(last, to)
    : 0
  // Large venue access belongs in its own segment instead of being hidden in a transit trace.
  return startGap <= 300 && endGap <= 300
}

export function applyLocalRouteReferencePackage(
  scenario: Scenario,
  bundle: LocalRouteReferencePackage,
  places: readonly Place[] = [],
): AppliedLocalRouteReferences {
  if (scenario.immutable)
    throw new Error(
      "Local route references can only be applied to a working scenario."
    )

  const next = structuredClone(scenario)
  const result: AppliedLocalRouteReferences = {
    scenario: next,
    added: 0,
    updated: 0,
    alreadyApplied: 0,
    unmatched: 0,
    protected: 0,
    guidanceAdded: 0,
    guidanceUpdated: 0,
    routeDetailsAdded: 0,
    geometryRejected: 0,
    schematicAdded: 0,
  }
  const appliedAt = new Date().toISOString()

  for (const reference of bundle.references) {
    const sourceRevision = [
      bundle.source.pbfSha256,
      bundle.source.routingGraphManifestSha256,
      bundle.source.routingEngine,
      bundle.source.profile,
    ].join(":")
    const day = next.days.find((item) => item.date === reference.date)
    const endpointMatches = day
      ? [
          ...day.legs.map((leg) => ({
            id: leg.id,
            activityId: leg.toActivityId,
            legacySource: leg.legacySource,
            segments: leg.segments,
            type: "leg" as const,
            leg,
            activity: null,
          })),
          ...day.activities.flatMap((activity) =>
            activity.segments?.length
              ? [
                  {
                    id: activity.id,
                    activityId: activity.id,
                    legacySource: activity.legacySource,
                    segments: activity.segments,
                    type: "activity" as const,
                    leg: null,
                    activity,
                  },
                ]
              : []
          ),
        ].filter((target) =>
          target.segments.some(
            (segment) =>
              segment.fromPlaceId === reference.fromPlaceId &&
              segment.toPlaceId === reference.toPlaceId &&
              segment.mode === reference.mode
          )
        )
      : []
    const exactSourceMatches = endpointMatches.filter(
      (item) => sourceRouteId(item.legacySource) === reference.sourceRouteId
    )
    const matchingRouteLegs = exactSourceMatches.length
      ? exactSourceMatches
      : endpointMatches
    const exactLeg = matchingRouteLegs.find((item) => {
      const identity = sourceRouteIdentity(item.legacySource)
      return identity?.sourceRouteIndex === reference.sourceRouteIndex
    })
    const leg =
      exactLeg ??
      (matchingRouteLegs.length === 1 ? matchingRouteLegs[0] : undefined)
    const segment = leg?.segments.find(
      (item) =>
        item.fromPlaceId === reference.fromPlaceId &&
        item.toPlaceId === reference.toPlaceId &&
        item.mode === reference.mode
    )

    if (!leg || !segment || segment.mode !== reference.mode) {
      result.unmatched++
      continue
    }
    const hasGeometryCandidate = Boolean(
      reference.coordinates &&
      reference.geometryQuality &&
      reference.geometryModel &&
      reference.endpointSnapMeters
    )
    const endpointsMatch = referenceMatchesKnownPlaceEndpoints(reference, places)
    if (hasGeometryCandidate && !endpointsMatch) result.geometryRejected++
    const hasGeometry = hasGeometryCandidate && endpointsMatch
    const sameSourceReference =
      segment.geometryQuality === "reference" &&
      (segment.geometrySourcePackageUrl === bundle.source.url ||
        (segment.geometrySourcePackageUrl == null &&
          segment.geometrySourceUrl === bundle.source.url &&
          segment.geometrySourceName === bundle.source.name))
    const protectedGeometry =
      hasGeometry &&
      (segment.geometryQuality === "verified" ||
        (segment.geometryQuality === "reference" && !sameSourceReference))
    if (protectedGeometry) result.protected++
    const geometryAlreadyApplied =
      hasGeometry &&
      sameSourceReference &&
      segment.geometrySourceModel === reference.geometryModel &&
      segment.geometrySourceRevision === sourceRevision &&
      JSON.stringify(segment.geometry) === JSON.stringify(reference.coordinates)
    if (geometryAlreadyApplied) result.alreadyApplied++
    const geometryChanged =
      hasGeometry && !protectedGeometry && !geometryAlreadyApplied
    const geometryRefresh = geometryChanged && sameSourceReference
    const restoresSingleSegmentConnection = Boolean(
      leg.type === "leg" &&
      leg.leg?.reconnectRequired &&
      leg.leg.segments.length === 1 &&
      hasGeometry &&
      !protectedGeometry &&
      (geometryChanged || geometryAlreadyApplied) &&
      (reference.geometryDirection ?? "forward") !== "unknown"
    )
    const geometrySourceUrl =
      reference.routeRelation?.sourceUrl ??
      reference.routeWay?.sourceUrl ??
      bundle.source.url
    const geometrySourceName = reference.routeRelation
      ? "OpenStreetMap route relation"
      : reference.routeWay
        ? "OpenStreetMap transport way"
        : bundle.source.name
    const guidance = reference.guidance ?? null
    const guidanceMarker = guidance
      ? `[Local route guidance: ${guidance.note}]`
      : ""
    const guidanceAlreadyApplied = Boolean(
      guidance &&
      segment.routeGuidanceSourceUrl === guidance.sourceUrl &&
      segment.routeGuidanceSourceRevision === sourceRevision &&
      segment.note.includes(guidanceMarker)
    )
    const guidanceChanged = Boolean(guidance && !guidanceAlreadyApplied)
    const exactJourneyStopRange = exactTransitJourneyStopRange(reference)
    const schematicStopCoordinates = exactJourneyStopRange && reference.routeRelation?.transitStops
      ? (() => {
          const stops = reference.routeRelation!.transitStops!
          const from = stops.find((stop) => stop.id === exactJourneyStopRange.fromStopId)
          const to = stops.find((stop) => stop.id === exactJourneyStopRange.toStopId)
          return from?.coordinate && to?.coordinate
            ? [from.coordinate, to.coordinate] as [[number, number], [number, number]]
            : null
        })()
      : null
    const sameSourceSchematicReference =
      segment.geometryQuality === "schematic" &&
      segment.geometrySourcePackageUrl === bundle.source.url
    const canAddSchematic = Boolean(
      !hasGeometry && schematicStopCoordinates &&
      (segment.geometryQuality === "unknown" || sameSourceSchematicReference)
    )
    const schematicAlreadyApplied = Boolean(
      canAddSchematic && sameSourceSchematicReference &&
      segment.geometrySourceRevision === sourceRevision &&
      JSON.stringify(segment.geometry) === JSON.stringify(schematicStopCoordinates)
    )
    const schematicChanged = Boolean(canAddSchematic && !schematicAlreadyApplied)
    if (schematicAlreadyApplied) result.alreadyApplied++
    const sourcedRouteRelation = reference.routeRelation
      ? {
          ...reference.routeRelation,
          ...(exactJourneyStopRange
            ? { journeyStopRange: exactJourneyStopRange }
            : {}),
        }
      : null
    const relationChanged = Boolean(
      sourcedRouteRelation &&
      JSON.stringify(segment.routeRelation ?? null) !==
        JSON.stringify(sourcedRouteRelation)
    )
    const wayChanged = Boolean(
      reference.routeWay &&
      JSON.stringify(segment.routeWay ?? null) !==
        JSON.stringify(reference.routeWay)
    )
    if (relationChanged || wayChanged) result.routeDetailsAdded++
    if (guidanceAlreadyApplied && !geometryAlreadyApplied && !schematicAlreadyApplied)
      result.alreadyApplied++
    if (guidanceChanged) {
      const hadGuidanceSource = Boolean(
        segment.routeGuidanceSourceUrl ||
          segment.routeGuidanceSourceName ||
          segment.routeGuidanceObservedAt,
      )
      if (hadGuidanceSource) result.guidanceUpdated++
      else result.guidanceAdded++
    }
    if (!geometryChanged && !schematicChanged && !guidanceChanged && !relationChanged && !wayChanged && !restoresSingleSegmentConnection)
      continue

    const before = {
      geometry: segment.geometry ? structuredClone(segment.geometry) : null,
      geometryQuality: segment.geometryQuality,
      geometrySourceUrl: segment.geometrySourceUrl ?? null,
      geometrySourceName: segment.geometrySourceName ?? null,
      geometrySourcePackageUrl: segment.geometrySourcePackageUrl ?? null,
      geometrySourceModel: segment.geometrySourceModel ?? null,
      geometrySourceRevision: segment.geometrySourceRevision ?? null,
      geometryDistanceKm: segment.geometryDistanceKm ?? null,
      geometryDurationMinutes: segment.geometryDurationMinutes ?? null,
      geometryEndpointSnapMeters: segment.geometryEndpointSnapMeters ?? null,
      geometryDirection: segment.geometryDirection ?? null,
      boardAt: segment.boardAt,
      exitAt: segment.exitAt,
      operatorPolicy: segment.operatorPolicy,
      routeGuidanceSourceUrl: segment.routeGuidanceSourceUrl ?? null,
      routeRelation: segment.routeRelation ?? null,
      routeWay: segment.routeWay ?? null,
    }
    let note = segment.note
    if (guidanceChanged && guidance) {
      note = note.replace(/\s*\[Local route guidance: [^\]]*\]/gu, "").trim()
      note = [note, guidanceMarker].filter(Boolean).join(" ")
    }
    const schematicMarker = "[Schematic transit connector: sourced stop positions only; actual route path unknown.]"
    if (schematicChanged) {
      note = note.replace(/\s*\[Schematic transit connector: [^\]]*\]/gu, "").trim()
      note = [note, schematicMarker].filter(Boolean).join(" ")
    }
    if (geometryChanged) {
      note = note.replace(/\s*\[Schematic transit connector: [^\]]*\]/gu, "").trim()
    }
    const updated: Segment = {
      ...segment,
      ...(geometryChanged
        ? {
            geometry: reference.coordinates!,
            geometryQuality: "reference" as const,
            geometryDirection: reference.geometryDirection ?? "forward",
            geometrySourceUrl,
            geometrySourceName,
            geometrySourcePackageUrl: bundle.source.url,
            geometrySourceModel: reference.geometryModel!,
            geometrySourceRevision: sourceRevision,
            geometryDistanceKm: reference.geometryDistanceKm ?? null,
            geometryDurationMinutes: reference.geometryDurationMinutes ?? null,
            geometryEndpointSnapMeters: reference.endpointSnapMeters!,
          }
        : {}),
      ...(schematicChanged
        ? {
            geometry: schematicStopCoordinates!,
            geometryQuality: "schematic" as const,
            geometryDirection: "forward" as const,
            geometrySourceUrl: reference.routeRelation!.sourceUrl,
            geometrySourceName: "OpenStreetMap transit stop relation",
            geometrySourcePackageUrl: bundle.source.url,
            geometrySourceModel: "transit" as const,
            geometrySourceRevision: sourceRevision,
            geometryDistanceKm: null,
            geometryDurationMinutes: null,
            geometryEndpointSnapMeters: null,
          }
        : {}),
      ...(guidanceChanged && guidance
        ? {
            boardAt: segment.boardAt ?? guidance.boardAt,
            exitAt: segment.exitAt ?? guidance.exitAt,
            operatorPolicy:
              segment.operatorPolicy ?? guidance.operatorPolicy ?? null,
            routeGuidanceSourceUrl: guidance.sourceUrl,
            routeGuidanceSourceName: guidance.sourceName,
            routeGuidanceObservedAt: guidance.observedAt,
            routeGuidanceSourceRevision: sourceRevision,
          }
        : {}),
      ...(relationChanged && reference.routeRelation
        ? { routeRelation: sourcedRouteRelation! }
        : {}),
      ...(wayChanged && reference.routeWay
        ? { routeWay: reference.routeWay }
        : {}),
      note,
    }
    const nextSegments = leg.segments.map((item) =>
      item.id === segment.id ? updated : item
    )
    if (leg.type === "leg" && leg.leg) {
      leg.leg.segments = nextSegments
      if ((geometryChanged || schematicChanged) && leg.leg.segments.length === 1)
        leg.leg.geometryQuality = geometryChanged ? "reference" : "schematic"
      if (restoresSingleSegmentConnection) leg.leg.reconnectRequired = false
    } else if (leg.activity) {
      leg.activity.segments = nextSegments
    }
    next.edits.push({
      id: `local-route-reference:${reference.sourceRouteIndex}:${reference.date}:${bundle.source.pbfSha256.slice(0, 12)}-${bundle.source.routingGraphManifestSha256.slice(0, 12)}`,
      action: "evidence",
      activityId: leg.activityId,
      before,
      after: {
        geometry: geometryChanged || schematicChanged
          ? structuredClone(updated.geometry)
          : (segment.geometry ? structuredClone(segment.geometry) : null),
        geometryQuality: geometryChanged
          ? "reference"
          : schematicChanged ? "schematic" : segment.geometryQuality,
        geometryDirection: geometryChanged
          ? (reference.geometryDirection ?? "forward")
          : schematicChanged ? "forward" : (segment.geometryDirection ?? null),
        sourceRouteId: reference.sourceRouteId,
        sourceRouteIndex: reference.sourceRouteIndex,
        geometrySourceUrl: geometryChanged
          ? geometrySourceUrl
          : schematicChanged ? reference.routeRelation!.sourceUrl : (segment.geometrySourceUrl ?? null),
        dataUrl: bundle.source.dataUrl,
        geometrySourceName: geometryChanged
          ? geometrySourceName
          : schematicChanged ? "OpenStreetMap transit stop relation" : (segment.geometrySourceName ?? null),
        geometrySourcePackageUrl: geometryChanged
          ? bundle.source.url
          : schematicChanged ? bundle.source.url : (segment.geometrySourcePackageUrl ?? null),
        geometrySourceModel: geometryChanged
          ? reference.geometryModel
          : schematicChanged ? "transit" : (segment.geometrySourceModel ?? null),
        geometrySourceRevision: geometryChanged
          ? sourceRevision
          : schematicChanged ? sourceRevision : (segment.geometrySourceRevision ?? null),
        geometryDistanceKm: geometryChanged
          ? (reference.geometryDistanceKm ?? null)
          : schematicChanged ? null : (segment.geometryDistanceKm ?? null),
        geometryDurationMinutes: geometryChanged
          ? (reference.geometryDurationMinutes ?? null)
          : schematicChanged ? null : (segment.geometryDurationMinutes ?? null),
        geometryEndpointSnapMeters: geometryChanged
          ? (reference.endpointSnapMeters ?? null)
          : schematicChanged ? null : (segment.geometryEndpointSnapMeters ?? null),
        pbfSha256: bundle.source.pbfSha256,
        routingGraphManifestSha256: bundle.source.routingGraphManifestSha256,
        routingEngine: bundle.source.routingEngine,
        profile: bundle.source.profile,
        osmReplicationTimestamp: bundle.source.osmReplicationTimestamp,
        endpointSnapMeters: geometryChanged
          ? (reference.endpointSnapMeters ?? null)
          : (segment.geometryEndpointSnapMeters ?? null),
        endpointSources: reference.endpointSources ?? null,
        routeRelation: reference.routeRelation ?? null,
        routeWay: reference.routeWay ?? null,
        operatorGuidance: guidance ? structuredClone(guidance) : null,
        routeGuidanceSourceUrl: guidanceChanged
          ? (guidance?.sourceUrl ?? null)
          : (segment.routeGuidanceSourceUrl ?? null),
      },
      at: appliedAt,
      reason: geometryRefresh
        ? "Refreshed a local OpenStreetMap walking-network shape reference from a newer routing graph. It does not change travel time, departure, service, or entrance facts."
        : geometryChanged
          ? `Added a local OpenStreetMap ${reference.mode} route shape reference. It does not change travel time, departure, service, or entrance facts.`
          : schematicChanged
            ? "Added a dotted connector between sourced transit stops. The actual route path is unknown, and this does not change timetable facts."
          : "Added sourced local route relation or operator guidance without changing timetable facts.",
    })
    if (geometryChanged) {
      if (geometryRefresh) result.updated++
      else result.added++
    }
    if (schematicChanged) result.schematicAdded++
  }

  return result
}

export function parseLocalRouteReferencePackage(
  text: string
): LocalRouteReferencePackage {
  if (new TextEncoder().encode(text).byteLength > 20_000_000)
    throw new Error("Route reference package exceeds the 20 MB import limit.")
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error("Route reference package is not valid JSON.")
  }
  return localRouteReferencePackageSchema.parse(parsed)
}
