import type { DayPlan, Place, RouteLeg, Segment } from "./model"
import { attachValhallaGeometryReference, type ValhallaRouteReference } from "./valhalla"

export interface WalkRouteWorkItem {
  legId: string
  fromActivityId: string
  toActivityId: string
  fromPlaceId: string
  toPlaceId: string
  fromCoordinate: [number, number]
  toCoordinate: [number, number]
  fromCoordinateRevision: string
  toCoordinateRevision: string
  legRevision: string
}

export interface WalkRouteBlocker {
  legId: string
  reason: "missing_origin" | "missing_destination" | "invalid_coordinate" | "needs_review"
}

export interface WalkRouteBatchPlan {
  eligible: WalkRouteWorkItem[]
  blocked: WalkRouteBlocker[]
  omittedCount: number
}

export function routeLegPlaceEndpoints(
  leg: RouteLeg,
  fromActivityPlaceId: string | null | undefined,
  toActivityPlaceId: string | null | undefined,
): { fromPlaceId: string | null; toPlaceId: string | null } {
  const explicitFrom = leg.segments.find((segment) => typeof segment.fromPlaceId === "string" && segment.fromPlaceId.length > 0)?.fromPlaceId
  const explicitTo = [...leg.segments].reverse().find((segment) => typeof segment.toPlaceId === "string" && segment.toPlaceId.length > 0)?.toPlaceId
  return {
    fromPlaceId: explicitFrom ?? fromActivityPlaceId ?? null,
    toPlaceId: explicitTo ?? toActivityPlaceId ?? null,
  }
}

export function isWalkRouteWorkItemCurrent(expected: WalkRouteWorkItem, current: WalkRouteWorkItem | undefined): boolean {
  return Boolean(current
    && expected.legId === current.legId
    && expected.fromActivityId === current.fromActivityId
    && expected.toActivityId === current.toActivityId
    && expected.fromPlaceId === current.fromPlaceId
    && expected.toPlaceId === current.toPlaceId
    && expected.legRevision === current.legRevision
    && expected.fromCoordinateRevision === current.fromCoordinateRevision
    && expected.toCoordinateRevision === current.toCoordinateRevision
    && JSON.stringify(expected.fromCoordinate) === JSON.stringify(current.fromCoordinate)
    && JSON.stringify(expected.toCoordinate) === JSON.stringify(current.toCoordinate))
}

function validCoordinate(coordinate: Place["coordinate"]): coordinate is [number, number] {
  return coordinate !== null
    && Number.isFinite(coordinate[0])
    && Number.isFinite(coordinate[1])
    && coordinate[0] >= -180
    && coordinate[0] <= 180
    && coordinate[1] >= -90
    && coordinate[1] <= 90
}

export function placeCoordinateRevision(place: Place): string {
  return JSON.stringify({
    coordinate: place.coordinate,
    coordinateKind: place.coordinateKind ?? null,
    evidence: place.evidence.filter((item) => item.field === "coordinate").map((item) => ({
      id: item.id,
      sourceUrl: item.sourceUrl,
      observedAt: item.observedAt,
      validUntil: item.validUntil,
      status: item.status,
    })),
  })
}

export function routeLegRevision(leg: RouteLeg): string {
  return JSON.stringify(leg)
}

function isUnresolvedWalk(leg: RouteLeg) {
  if (leg.mode !== "walk" && !(leg.mode === "unknown" && leg.reconnectRequired)) return false
  if (leg.segments.some((segment) => ["rail", "metro", "bus", "shuttle", "ropeway", "ferry", "flight", "drive", "taxi"].includes(segment.mode))) return false
  if (leg.reconnectRequired) return true
  return leg.geometryQuality === "unknown"
    || leg.geometryQuality === "schematic"
    || !leg.segments.some((segment) => segment.geometry && segment.geometry.length >= 2)
}

function hasSegmentFacts(segment: Segment) {
  return Boolean(segment.departure || segment.arrival || segment.boardAt || segment.exitAt || segment.operatorPolicy || segment.sourceUrl || segment.sourceName)
    || segment.durationMinutes !== null
}

function isEmptyReconnectPlaceholder(segment: Segment, leg: RouteLeg) {
  return leg.reconnectRequired
    && (segment.kind === "transfer" || segment.kind === "unknown")
    && segment.mode === "unknown"
    && !segment.geometry?.length
    && !hasSegmentFacts(segment)
}

function needsRouteReview(leg: RouteLeg) {
  const walkingSegments = leg.segments.filter((segment) => segment.mode === "walk")
  if (walkingSegments.length > 1) return true
  if (leg.segments.some((segment) => segment.mode === "bike" || segment.mode === "transfer")) return true
  if (leg.segments.some((segment) => segment.kind === "wait" || segment.kind === "buffer" || segment.kind === "ride")) return true
  if (leg.segments.some((segment) => segment.geometryQuality === "verified" && segment.geometry?.length)) return true
  return leg.segments.some((segment) => segment.mode === "unknown" && !isEmptyReconnectPlaceholder(segment, leg))
}

export function buildWalkRouteBatch(day: DayPlan, places: Place[], limit = Number.MAX_SAFE_INTEGER): WalkRouteBatchPlan {
  const activityById = new Map(day.activities.map((activity) => [activity.id, activity]))
  const placeById = new Map(places.map((place) => [place.id, place]))
  const eligible: WalkRouteWorkItem[] = []
  const blocked: WalkRouteBlocker[] = []

  for (const leg of day.legs) {
    if (!isUnresolvedWalk(leg)) continue
    const fromActivity = activityById.get(leg.fromActivityId)
    const toActivity = activityById.get(leg.toActivityId)
    if (!fromActivity || !toActivity || fromActivity.status === "skipped" || toActivity.status === "skipped") continue

    if (needsRouteReview(leg)) {
      blocked.push({ legId: leg.id, reason: "needs_review" })
      continue
    }

    const { fromPlaceId, toPlaceId } = routeLegPlaceEndpoints(leg, fromActivity.placeId, toActivity.placeId)
    const fromPlace = fromPlaceId ? placeById.get(fromPlaceId) : undefined
    const toPlace = toPlaceId ? placeById.get(toPlaceId) : undefined
    if (!fromPlace?.coordinate) {
      blocked.push({ legId: leg.id, reason: "missing_origin" })
      continue
    }
    if (!toPlace?.coordinate) {
      blocked.push({ legId: leg.id, reason: "missing_destination" })
      continue
    }
    if (!validCoordinate(fromPlace.coordinate) || !validCoordinate(toPlace.coordinate)) {
      blocked.push({ legId: leg.id, reason: "invalid_coordinate" })
      continue
    }
    if (fromPlace.id === toPlace.id) continue

    eligible.push({
      legId: leg.id,
      fromActivityId: fromActivity.id,
      toActivityId: toActivity.id,
      fromPlaceId: fromPlace.id,
      toPlaceId: toPlace.id,
      fromCoordinate: [...fromPlace.coordinate],
      toCoordinate: [...toPlace.coordinate],
      fromCoordinateRevision: placeCoordinateRevision(fromPlace),
      toCoordinateRevision: placeCoordinateRevision(toPlace),
      legRevision: routeLegRevision(leg),
    })
  }

  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : eligible.length
  return { eligible: eligible.slice(0, safeLimit), blocked, omittedCount: Math.max(0, eligible.length - safeLimit) }
}

export function makeWalkReferenceSegment(item: WalkRouteWorkItem, route: ValhallaRouteReference, locale: "en" | "ko" = "en"): Segment {
  const segment: Segment = {
    id: `valhalla-batch:${item.legId}`,
    kind: "walk",
    mode: "walk",
    fromPlaceId: item.fromPlaceId,
    toPlaceId: item.toPlaceId,
    departure: null,
    arrival: null,
    durationMinutes: route.durationMinutes,
    durationStatus: route.durationMinutes === null ? "unknown" : "estimate",
    distanceKm: route.distanceKm,
    geometry: route.geometry,
    geometryQuality: "reference",
    boardAt: null,
    exitAt: null,
    operatorPolicy: null,
    sourceUrl: route.endpointUrl,
    sourceName: route.sourceName ?? "Valhalla route engine",
    note: locale === "ko"
      ? "저장된 장소 좌표 사이의 보행 경로 참조입니다. 경로와 시간은 제공자 추정치이며 좌표 정확도, 실제 입구, 겨울 길 상태, 폐쇄 여부, 유모차 접근성 및 현재 상황은 확인되지 않았습니다."
      : "Requested walking-network reference between the saved place points. The route and duration are provider estimates; endpoint precision, venue entrances, winter conditions, closures, stroller access and current conditions are not confirmed.",
  }
  return attachValhallaGeometryReference(segment, route, { fromPlaceId: item.fromPlaceId, toPlaceId: item.toPlaceId })
}

export function replaceUnresolvedWalkGeometry(leg: RouteLeg, reference: Segment): RouteLeg {
  const replaceableWalk = (segment: Segment) => segment.mode === "walk" && segment.geometryQuality !== "verified"
  const replaceablePlaceholder = (segment: Segment) => isEmptyReconnectPlaceholder(segment, leg)
  const replacementIndex = leg.segments.findIndex((segment) => replaceableWalk(segment))
    .valueOf()
  const placeholderIndex = leg.segments.findIndex((segment) => replaceablePlaceholder(segment))
  const sourceIndex = replacementIndex >= 0 ? replacementIndex : placeholderIndex
  const source = sourceIndex >= 0 ? leg.segments[sourceIndex] : undefined
  const useRouteDuration = !source || source.durationMinutes === null || source.durationStatus === "estimate" || source.durationStatus === "stale"
  const mergedReference: Segment = source ? {
    ...reference,
    departure: source.departure,
    arrival: source.arrival,
    durationMinutes: useRouteDuration && reference.durationMinutes !== null ? reference.durationMinutes : source.durationMinutes ?? reference.durationMinutes,
    durationStatus: useRouteDuration && reference.durationMinutes !== null ? "estimate" : source.durationMinutes === null ? reference.durationStatus : source.durationStatus,
    distanceKm: source.distanceKm ?? reference.distanceKm,
    boardAt: source.boardAt,
    exitAt: source.exitAt,
    operatorPolicy: source.operatorPolicy,
    sourceUrl: source.sourceUrl ?? reference.sourceUrl,
    sourceName: source.sourceName ?? reference.sourceName,
    note: [reference.note, source.note.trim() ? `Previous itinerary note: ${source.note.trim()}` : ""].filter(Boolean).join(" "),
  } : reference
  const preserved: Segment[] = []
  leg.segments.forEach((segment, index) => {
    if (index === sourceIndex) {
      preserved.push(mergedReference)
      return
    }
    if (replaceableWalk(segment) || replaceablePlaceholder(segment)) return
    preserved.push(segment)
  })
  if (sourceIndex < 0) preserved.push(reference)
  return {
    ...leg,
    mode: "walk",
    segments: preserved,
    geometryQuality: "reference",
    reconnectRequired: false,
  }
}
