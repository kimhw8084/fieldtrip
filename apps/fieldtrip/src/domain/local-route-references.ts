import { z } from "zod"
import type { Scenario, Segment } from "./model"

const mapCoordinate = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)])
const endpointSource = z.object({
  kind: z.enum(["package_sourced_point", "unique_exact_osm_node_name_match_not_entrance"]),
  coordinateStatus: z.string().max(80).optional(),
  osmNodeId: z.string().max(32).optional(),
  osmVersion: z.number().int().min(1).max(2_000_000_000).optional(),
  osmTimestamp: z.string().max(40).nullable().optional(),
  matchedNameTag: z.string().max(40).optional(),
})

export const localRouteReferencePackageSchema = z.object({
  schema: z.literal("fieldtrip-local-route-references/v1"),
  source: z.object({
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
    profile: z.literal("pedestrian"),
    method: z.string().min(1).max(500),
    limits: z.string().min(1).max(1000),
  }),
  references: z.array(z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    sourceRouteIndex: z.number().int().min(0).max(5000),
    sourceRouteId: z.string().min(1).max(160),
    fromPlaceId: z.string().min(1).max(160),
    toPlaceId: z.string().min(1).max(160),
    mode: z.literal("walk"),
    geometryQuality: z.literal("reference"),
    geometryModel: z.literal("pedestrian"),
    coordinates: z.array(mapCoordinate).min(2).max(100_000),
    geometryDistanceKm: z.number().min(0).max(100_000).nullable(),
    geometryDurationMinutes: z.number().min(0).max(2880).nullable(),
    endpointSnapMeters: z.object({ from: z.number().min(0).max(120), to: z.number().min(0).max(120) }),
    endpointSources: z.object({ from: endpointSource, to: endpointSource }),
  }).strict()).max(1000),
  rejectedCounts: z.record(z.string().max(100), z.number().int().min(0)).optional(),
}).strict()

export type LocalRouteReferencePackage = z.infer<typeof localRouteReferencePackageSchema>

export interface AppliedLocalRouteReferences {
  scenario: Scenario
  added: number
  updated: number
  alreadyApplied: number
  unmatched: number
  protected: number
}

function sourceRouteIdentity(value: unknown): { sourceRouteId: string; sourceRouteIndex: number } | null {
  if (!value || typeof value !== "object") return null
  const source = value as Record<string, unknown>
  if (typeof source.sourceRouteId !== "string" || typeof source.sourceRouteIndex !== "number") return null
  return { sourceRouteId: source.sourceRouteId, sourceRouteIndex: source.sourceRouteIndex }
}

function sourceRouteId(value: unknown): string | null {
  if (!value || typeof value !== "object") return null
  const source = value as Record<string, unknown>
  return typeof source.sourceRouteId === "string" ? source.sourceRouteId : null
}

export function applyLocalRouteReferencePackage(scenario: Scenario, bundle: LocalRouteReferencePackage): AppliedLocalRouteReferences {
  if (scenario.immutable) throw new Error("Local route references can only be applied to a working scenario.")

  const next = structuredClone(scenario)
  const result: AppliedLocalRouteReferences = { scenario: next, added: 0, updated: 0, alreadyApplied: 0, unmatched: 0, protected: 0 }
  const appliedAt = new Date().toISOString()

  for (const reference of bundle.references) {
    const sourceRevision = [
      bundle.source.pbfSha256,
      bundle.source.routingGraphManifestSha256,
      bundle.source.routingEngine,
      bundle.source.profile,
    ].join(":")
    const day = next.days.find((item) => item.date === reference.date)
    const endpointMatches = day?.legs.filter((item) => item.segments.some((segment) =>
      segment.fromPlaceId === reference.fromPlaceId
        && segment.toPlaceId === reference.toPlaceId
        && segment.mode === "walk")) ?? []
    const exactSourceMatches = endpointMatches.filter((item) => sourceRouteId(item.legacySource) === reference.sourceRouteId)
    const matchingRouteLegs = exactSourceMatches.length ? exactSourceMatches : endpointMatches
    const exactLeg = matchingRouteLegs.find((item) => {
      const identity = sourceRouteIdentity(item.legacySource)
      return identity?.sourceRouteIndex === reference.sourceRouteIndex
    })
    const leg = exactLeg ?? (matchingRouteLegs.length === 1 ? matchingRouteLegs[0] : undefined)
    const segment = leg?.segments.find((item) => item.fromPlaceId === reference.fromPlaceId && item.toPlaceId === reference.toPlaceId && item.mode === "walk")

    if (!leg || !segment || segment.mode !== "walk" || reference.mode !== "walk") {
      result.unmatched++
      continue
    }
    if (segment.geometryQuality === "verified" || (segment.geometryQuality === "reference" && segment.geometrySourceUrl !== bundle.source.url)) {
      result.protected++
      continue
    }
    const sameSourceReference = segment.geometryQuality === "reference" && segment.geometrySourceUrl === bundle.source.url
    if (sameSourceReference && segment.geometrySourceModel === reference.geometryModel && segment.geometrySourceRevision === sourceRevision) {
      result.alreadyApplied++
      continue
    }
    const isRefresh = sameSourceReference

    const before = {
      geometryQuality: segment.geometryQuality,
      geometrySourceUrl: segment.geometrySourceUrl ?? null,
      geometrySourceModel: segment.geometrySourceModel ?? null,
      geometrySourceRevision: segment.geometrySourceRevision ?? null,
      geometryEndpointSnapMeters: segment.geometryEndpointSnapMeters ?? null,
    }
    const updated: Segment = {
      ...segment,
      geometry: reference.coordinates,
      geometryQuality: "reference",
      geometrySourceUrl: bundle.source.url,
      geometrySourceName: bundle.source.name,
      geometrySourceModel: reference.geometryModel,
      geometrySourceRevision: sourceRevision,
      geometryDistanceKm: reference.geometryDistanceKm,
      geometryDurationMinutes: reference.geometryDurationMinutes,
      geometryEndpointSnapMeters: reference.endpointSnapMeters,
    }
    leg.segments = leg.segments.map((item) => item.id === segment.id ? updated : item)
    if (leg.segments.length === 1) leg.geometryQuality = "reference"
    next.edits.push({
      id: `local-route-reference:${reference.sourceRouteIndex}:${reference.date}:${bundle.source.pbfSha256.slice(0, 12)}-${bundle.source.routingGraphManifestSha256.slice(0, 12)}`,
      action: "evidence",
      activityId: leg.toActivityId,
      before,
      after: {
        geometryQuality: "reference",
        sourceRouteId: reference.sourceRouteId,
        sourceRouteIndex: reference.sourceRouteIndex,
        geometrySourceUrl: bundle.source.url,
        dataUrl: bundle.source.dataUrl,
        geometrySourceName: bundle.source.name,
        geometrySourceModel: reference.geometryModel,
        geometrySourceRevision: sourceRevision,
        geometryDistanceKm: reference.geometryDistanceKm,
        geometryDurationMinutes: reference.geometryDurationMinutes,
        geometryEndpointSnapMeters: reference.endpointSnapMeters,
        pbfSha256: bundle.source.pbfSha256,
        routingGraphManifestSha256: bundle.source.routingGraphManifestSha256,
        routingEngine: bundle.source.routingEngine,
        profile: bundle.source.profile,
        osmReplicationTimestamp: bundle.source.osmReplicationTimestamp,
        endpointSnapMeters: reference.endpointSnapMeters,
        endpointSources: reference.endpointSources,
      },
      at: appliedAt,
      reason: isRefresh
        ? "Refreshed a local OpenStreetMap walking-network shape reference from a newer routing graph. It does not change travel time, departure, service, or entrance facts."
        : "Added a local OpenStreetMap walking-network shape reference. It does not change travel time, departure, service, or entrance facts.",
    })
    if (isRefresh) result.updated++
    else result.added++
  }

  return result
}

export function parseLocalRouteReferencePackage(text: string): LocalRouteReferencePackage {
  if (new TextEncoder().encode(text).byteLength > 20_000_000) throw new Error("Route reference package exceeds the 20 MB import limit.")
  let parsed: unknown
  try { parsed = JSON.parse(text) }
  catch { throw new Error("Route reference package is not valid JSON.") }
  return localRouteReferencePackageSchema.parse(parsed)
}
