import type { Activity, DayPlan, Place, RouteLeg, Segment } from "./model"
import { attachValhallaGeometryReference, type ValhallaRouteReference } from "./valhalla"

export interface WalkRouteWorkItem {
  /** Stable identifier for a reconnectable route or imported activity segment. */
  workItemId: string
  target: { kind: "leg"; legId: string }
    | { kind: "leg-segment"; legId: string; segmentId: string }
    | { kind: "activity-segment"; activityId: string; segmentId: string }
  /** Kept for existing route-batch scope callers; equals workItemId for either target. */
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
    && expected.workItemId === current.workItemId
    && expected.target.kind === current.target.kind
    && JSON.stringify(expected.target) === JSON.stringify(current.target)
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

export function activitySegmentRouteRevision(activity: Activity, segment: Segment): string {
  return JSON.stringify({
    activity: {
      id: activity.id,
      kind: activity.kind,
      status: activity.status,
      transport: activity.transport ? {
        mode: activity.transport.mode,
        fromPlaceId: activity.transport.fromPlaceId,
        toPlaceId: activity.transport.toPlaceId,
      } : null,
    },
    segment,
  })
}

function isUnresolvedWalk(leg: RouteLeg) {
  if (leg.mode !== "walk" && !(leg.mode === "unknown" && leg.reconnectRequired)) return false
  if (leg.segments.some((segment) => ["rail", "metro", "bus", "shuttle", "ropeway", "ferry", "flight", "drive", "taxi"].includes(segment.mode))) return false
  const completeSourcedPath = leg.segments.length > 0 && leg.segments.every((segment) =>
    segment.kind === "walk" && segment.mode === "walk" &&
    (segment.geometryQuality === "verified" || segment.geometryQuality === "reference")
      && Array.isArray(segment.geometry) && segment.geometry.length >= 2,
  )
  if (completeSourcedPath) return false
  if (leg.reconnectRequired) return true
  return leg.geometryQuality === "unknown"
    || leg.geometryQuality === "schematic"
    || !leg.segments.some((segment) => segment.geometry && segment.geometry.length >= 2)
}

function isUnresolvedWalkSegment(segment: Segment) {
  return segment.kind === "walk" && segment.mode === "walk"
    && segment.geometryQuality !== "verified"
    && (segment.geometryQuality === "unknown" || segment.geometryQuality === "schematic" || !segment.geometry || segment.geometry.length < 2)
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

  const addWorkItem = (input: {
    workItemId: string
    target: WalkRouteWorkItem["target"]
    fromActivityId: string
    toActivityId: string
    fromPlaceId: string | null
    toPlaceId: string | null
    sourceRevision: string
  }) => {
    const { fromPlaceId, toPlaceId } = input
    const block = (reason: WalkRouteBlocker["reason"]) => blocked.push({ legId: input.workItemId, reason })
    const fromPlace = fromPlaceId ? placeById.get(fromPlaceId) : undefined
    const toPlace = toPlaceId ? placeById.get(toPlaceId) : undefined
    if (!fromPlace?.coordinate) { block("missing_origin"); return }
    if (!toPlace?.coordinate) { block("missing_destination"); return }
    if (!validCoordinate(fromPlace.coordinate) || !validCoordinate(toPlace.coordinate)) { block("invalid_coordinate"); return }
    if (fromPlace.id === toPlace.id) return
    eligible.push({
      workItemId: input.workItemId,
      target: input.target,
      legId: input.workItemId,
      fromActivityId: input.fromActivityId,
      toActivityId: input.toActivityId,
      fromPlaceId: fromPlace.id,
      toPlaceId: toPlace.id,
      fromCoordinate: [...fromPlace.coordinate],
      toCoordinate: [...toPlace.coordinate],
      fromCoordinateRevision: placeCoordinateRevision(fromPlace),
      toCoordinateRevision: placeCoordinateRevision(toPlace),
      legRevision: input.sourceRevision,
    })
  }

  for (const leg of day.legs) {
    const fromActivity = activityById.get(leg.fromActivityId)
    const toActivity = activityById.get(leg.toActivityId)
    if (!fromActivity || !toActivity || fromActivity.status === "skipped" || toActivity.status === "skipped") continue

    const unresolvedWalkSegments = leg.segments.filter(isUnresolvedWalkSegment)
    if (isUnresolvedWalk(leg) && !needsRouteReview(leg)) {
      const { fromPlaceId, toPlaceId } = routeLegPlaceEndpoints(leg, fromActivity.placeId, toActivity.placeId)
      addWorkItem({
        workItemId: leg.id,
        target: { kind: "leg", legId: leg.id },
        fromActivityId: fromActivity.id,
        toActivityId: toActivity.id,
        fromPlaceId,
        toPlaceId,
        sourceRevision: routeLegRevision(leg),
      })
      continue
    }

    if (isUnresolvedWalk(leg) && needsRouteReview(leg) && unresolvedWalkSegments.length === 0) {
      blocked.push({ legId: leg.id, reason: "needs_review" })
      continue
    }

    for (const segment of unresolvedWalkSegments) {
      const workItemId = `leg-segment:${leg.id}:${segment.id}`
      addWorkItem({
        workItemId,
        target: { kind: "leg-segment", legId: leg.id, segmentId: segment.id },
        fromActivityId: fromActivity.id,
        toActivityId: toActivity.id,
        // A multimodal segment must use its own explicit stops; adjacent activities
        // can be different places from the boarding point or alighting entrance.
        fromPlaceId: segment.fromPlaceId ?? null,
        toPlaceId: segment.toPlaceId ?? null,
        sourceRevision: routeLegRevision(leg),
      })
    }
  }

  for (const activity of day.activities) {
    if (activity.status === "skipped" || (activity.kind !== "transport" && !activity.transport)) continue
    for (const segment of activity.segments ?? []) {
      if (!isUnresolvedWalkSegment(segment)) continue
      const fromPlaceId = segment.fromPlaceId ?? activity.transport?.fromPlaceId ?? null
      const toPlaceId = segment.toPlaceId ?? activity.transport?.toPlaceId ?? null
      const workItemId = `activity-segment:${activity.id}:${segment.id}`
      addWorkItem({
        workItemId,
        target: { kind: "activity-segment", activityId: activity.id, segmentId: segment.id },
        fromActivityId: activity.id,
        toActivityId: activity.id,
        fromPlaceId,
        toPlaceId,
        sourceRevision: activitySegmentRouteRevision(activity, segment),
      })
    }
  }

  const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : eligible.length
  return { eligible: eligible.slice(0, safeLimit), blocked, omittedCount: Math.max(0, eligible.length - safeLimit) }
}

export function makeWalkReferenceSegment(item: WalkRouteWorkItem, route: ValhallaRouteReference, locale: "en" | "ko" = "en"): Segment {
  const segment: Segment = {
    id: `valhalla-batch:${item.workItemId || item.legId}`,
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

export function replaceUnresolvedWalkSegmentGeometry(leg: RouteLeg, segmentId: string, reference: Segment): RouteLeg {
  const source = leg.segments.find((segment) => segment.id === segmentId)
  if (!source || !isUnresolvedWalkSegment(source)) return leg
  const useRouteDuration = source.durationMinutes === null || source.durationStatus === "estimate" || source.durationStatus === "stale"
  const mergedReference: Segment = {
    ...reference,
    id: source.id,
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
  }
  return { ...leg, segments: leg.segments.map((segment) => segment.id === segmentId ? mergedReference : segment) }
}
