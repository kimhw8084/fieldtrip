import type { Feature, FeatureCollection, LineString } from "geojson"
import type { DayPlan, Segment } from "./model"
import type { Locale } from "./labels"

export type MapCoordinate = [longitude: number, latitude: number]

export interface MapRouteProperties {
  routeId: string
  legId?: string
  activityId?: string
  segmentId: string
  segmentIndex: number
  segmentCount: number
  dayId: string
  mode: string
  kind: string
  geometryQuality: Segment["geometryQuality"]
  directional: boolean
  color: string
  weight: number
  offset: number
}

const routePalette = ["#51708b", "#9c624f", "#707a55", "#826d99", "#a08045", "#4b8584", "#a45d76", "#6e77a5", "#86704a", "#4d7780", "#9a6557"]

export function mapSegmentCoordinates(segment: Segment): MapCoordinate[] | null {
  if (segment.kind === "wait" || segment.kind === "buffer" || segment.geometryQuality === "unknown") return null
  if (!segment.geometry || segment.geometry.length < 2) return null
  if (segment.geometry.some(([longitude, latitude]) =>
    !Number.isFinite(longitude) || !Number.isFinite(latitude)
    || longitude < -180 || longitude > 180
    || latitude < -90 || latitude > 90,
  )) return null
  return segment.geometry
}

function geometryHasForwardDirection(segment: Segment): boolean {
  if (segment.geometryQuality === "verified" || segment.geometryDirection === "forward") return true
  if (segment.geometryDirection === "unknown") return false
  const provenance = `${segment.sourceName ?? ""} ${segment.geometrySourceName ?? ""} ${segment.note}`.toLowerCase()
  // Preserve direction cues on legacy route shapes while suppressing identified infrastructure-only corridors.
  return !provenance.includes("mlit n02-25") && !provenance.includes("corridor reference only")
}

export function routeSegmentGeometryLabel(segment: Segment, locale: Locale): string {
  if (!mapSegmentCoordinates(segment)) return locale === "ko" ? "경로 형태 미확인" : "geometry unknown"
  if (segment.geometryQuality === "verified") return locale === "ko" ? "확인된 경로" : "verified geometry"
  if (segment.geometryQuality === "reference") return locale === "ko" ? "경로 참고" : "route reference"
  return locale === "ko" ? "도식 관계 · 실제 경로 아님" : "schematic relation · not a route"
}

export function routeSegmentSummary(segment: Segment, locale: Locale): string {
  const mode = locale === "ko"
    ? ({ rail: "철도", metro: "지하철", bus: "버스", walk: "도보", car: "차량", ferry: "페리", ropeway: "로프웨이", shuttle: "셔틀", unknown: "수단 미확인", bike: "자전거", drive: "차량", flight: "항공", taxi: "택시", transfer: "환승" } as Record<string, string>)[segment.mode] ?? segment.mode
    : ({ rail: "Rail", metro: "Metro", bus: "Bus", walk: "Walk", car: "Car", ferry: "Ferry", ropeway: "Ropeway", shuttle: "Shuttle", unknown: "Mode unknown", bike: "Bike", drive: "Drive", flight: "Flight", taxi: "Taxi", transfer: "Transfer" } as Record<string, string>)[segment.mode] ?? segment.mode
  const kind = locale === "ko"
    ? ({ ride: "이동", walk: "도보 구간", wait: "대기", transfer: "환승", buffer: "여유 시간", unknown: "구간 미확인" } as const)[segment.kind] ?? segment.kind
    : ({ ride: "ride", walk: "walk", wait: "wait", transfer: "transfer", buffer: "buffer", unknown: "segment unknown" } as const)[segment.kind] ?? segment.kind
  const status = routeSegmentGeometryLabel(segment, locale)
  const duration = segment.durationMinutes === null
    ? locale === "ko" ? "시간 미확인" : "duration unknown"
    : `${Math.round(segment.durationMinutes)} min${({
      verified: "",
      planned: locale === "ko" ? " 계획" : " planned",
      estimate: locale === "ko" ? " 추정" : " estimate",
      unverified: locale === "ko" ? " 미검증" : " unverified",
      stale: locale === "ko" ? " 오래됨" : " stale",
      conflict: locale === "ko" ? " 충돌" : " conflict",
      unknown: locale === "ko" ? " 근거 상태 미확인" : " status unknown",
    } as const)[segment.durationStatus]}`
  const time = segment.departure || segment.arrival ? `${segment.departure ?? "—"} → ${segment.arrival ?? "—"}` : ""
  return [mode, kind, status, time, duration].filter(Boolean).join(" · ")
}

function segmentsForDay(day: DayPlan) {
  return [
    ...day.legs.flatMap((leg) => leg.segments),
    ...day.activities.filter((activity) => activity.status !== "skipped" && activity.transport).flatMap((activity) => activity.segments ?? []),
  ]
}

export function routeGeometryCoverage(days: DayPlan[]) {
  const segments = days.flatMap(segmentsForDay).filter((segment) => segment.kind !== "wait" && segment.kind !== "buffer")
  const count = (quality: Segment["geometryQuality"]) => segments.filter((segment) => segment.geometryQuality === quality && mapSegmentCoordinates(segment)).length
  const verified = count("verified")
  const reference = count("reference")
  const schematic = count("schematic")
  return { total: segments.length, verified, reference, schematic, mapped: verified + reference + schematic, unknown: segments.length - verified - reference - schematic }
}

export interface RouteContinuityEvidence {
  junctionCount: number
  sharedStopIdCount: number
  mismatchedStopIdCount: number
  unknownStopIdCount: number
  measuredEndpointGapCount: number
  unmeasuredEndpointGapCount: number
  largestEndpointGapMeters: number | null
}

function distanceMeters(from: MapCoordinate, to: MapCoordinate) {
  const radians = Math.PI / 180
  const latitudeDelta = (to[1] - from[1]) * radians
  const longitudeDelta = (to[0] - from[0]) * radians
  const fromLatitude = from[1] * radians
  const toLatitude = to[1] * radians
  const a = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(fromLatitude) * Math.cos(toLatitude) * Math.sin(longitudeDelta / 2) ** 2
  const normalizedA = Math.min(1, Math.max(0, a))
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(normalizedA), Math.sqrt(1 - normalizedA))
}

export function routeContinuityEvidence(segments: Segment[]): RouteContinuityEvidence {
  const pathSegments = segments.filter((segment) => segment.kind !== "wait" && segment.kind !== "buffer")
  const evidence: RouteContinuityEvidence = {
    junctionCount: Math.max(0, pathSegments.length - 1),
    sharedStopIdCount: 0,
    mismatchedStopIdCount: 0,
    unknownStopIdCount: 0,
    measuredEndpointGapCount: 0,
    unmeasuredEndpointGapCount: 0,
    largestEndpointGapMeters: null,
  }
  for (const [index, segment] of pathSegments.slice(1).entries()) {
    const previous = pathSegments[index]
    if (previous.toPlaceId && segment.fromPlaceId) {
      if (previous.toPlaceId === segment.fromPlaceId) evidence.sharedStopIdCount++
      else evidence.mismatchedStopIdCount++
    } else evidence.unknownStopIdCount++

    const previousCoordinates = mapSegmentCoordinates(previous)
    const nextCoordinates = mapSegmentCoordinates(segment)
    if (!previousCoordinates || !nextCoordinates) {
      evidence.unmeasuredEndpointGapCount++
      continue
    }
    const gap = distanceMeters(previousCoordinates.at(-1)!, nextCoordinates[0]!)
    evidence.measuredEndpointGapCount++
    evidence.largestEndpointGapMeters = Math.max(evidence.largestEndpointGapMeters ?? 0, gap)
  }
  return evidence
}

export function routeContinuitySummary(segments: Segment[], locale: Locale): string | null {
  const evidence = routeContinuityEvidence(segments)
  if (evidence.junctionCount === 0) return null
  if (locale === "ko") {
    const details = [
      evidence.sharedStopIdCount ? `같은 장소 ID ${evidence.sharedStopIdCount}개` : "",
      evidence.mismatchedStopIdCount ? `장소 ID 불일치 ${evidence.mismatchedStopIdCount}개` : "",
      evidence.unknownStopIdCount ? `장소 ID 미확인 ${evidence.unknownStopIdCount}개` : "",
      evidence.measuredEndpointGapCount ? `측정된 끝점 간격 최대 ${Math.round(evidence.largestEndpointGapMeters ?? 0)}m` : "",
      evidence.unmeasuredEndpointGapCount ? `끝점 간격 미측정 ${evidence.unmeasuredEndpointGapCount}개` : "",
    ].filter(Boolean)
    return `연결 근거 · 인접 구간 ${evidence.junctionCount}개 · ${details.join(" · ")}`
  }
  const details = [
    evidence.sharedStopIdCount ? `${evidence.sharedStopIdCount} shared place ID${evidence.sharedStopIdCount === 1 ? "" : "s"}` : "",
    evidence.mismatchedStopIdCount ? `${evidence.mismatchedStopIdCount} place ID mismatch${evidence.mismatchedStopIdCount === 1 ? "" : "es"}` : "",
    evidence.unknownStopIdCount ? `${evidence.unknownStopIdCount} unknown place ID${evidence.unknownStopIdCount === 1 ? "" : "s"}` : "",
    evidence.measuredEndpointGapCount ? `largest measured endpoint gap ${Math.round(evidence.largestEndpointGapMeters ?? 0)} m` : "",
    evidence.unmeasuredEndpointGapCount ? `${evidence.unmeasuredEndpointGapCount} unmeasured endpoint gap${evidence.unmeasuredEndpointGapCount === 1 ? "" : "s"}` : "",
  ].filter(Boolean)
  return `Join evidence · ${evidence.junctionCount} adjacent segment${evidence.junctionCount === 1 ? "" : "s"} · ${details.join(" · ")}`
}

function usableSegments(segments: Segment[]) {
  return segments.flatMap((segment, segmentIndex) => mapSegmentCoordinates(segment) ? [{ segment, segmentIndex }] : [])
}

export function buildMapRouteFeatures(days: DayPlan[], selectedLegId: string | null, selectedActivityId: string | null): FeatureCollection<LineString, MapRouteProperties> {
  const features: Feature<LineString, MapRouteProperties>[] = []
  for (const [dayIndex, day] of days.entries()) {
    const dayColor = routePalette[dayIndex % routePalette.length]
    for (const [legIndex, leg] of day.legs.entries()) {
      const drawable = usableSegments(leg.segments)
      for (const { segment, segmentIndex } of drawable) {
        features.push({
          type: "Feature",
          id: `${leg.id}:${segment.id}`,
          properties: {
            routeId: leg.id,
            legId: leg.id,
            segmentId: segment.id,
            segmentIndex,
            segmentCount: leg.segments.length,
            dayId: day.id,
            mode: segment.mode,
            kind: segment.kind,
            geometryQuality: segment.geometryQuality,
            directional: geometryHasForwardDirection(segment),
            color: dayColor,
            weight: leg.id === selectedLegId ? 6 : 3.5,
            offset: (dayIndex - (days.length - 1) / 2) * 2.5 + (legIndex - (day.legs.length - 1) / 2) * 1.4,
          },
          geometry: { type: "LineString", coordinates: segment.geometry! },
        })
      }
    }
    const transport = day.activities.filter((activity) => activity.status !== "skipped" && activity.transport)
    for (const [activityIndex, activity] of transport.entries()) {
      const activitySegments = activity.segments ?? []
      for (const { segment, segmentIndex } of usableSegments(activitySegments)) {
        features.push({
          type: "Feature",
          id: `activity-route:${activity.id}:${segment.id}`,
          properties: {
            routeId: activity.id,
            activityId: activity.id,
            segmentId: segment.id,
            segmentIndex,
            segmentCount: activitySegments.length,
            dayId: day.id,
            mode: segment.mode,
            kind: segment.kind,
            geometryQuality: segment.geometryQuality,
            directional: geometryHasForwardDirection(segment),
            color: dayColor,
            weight: activity.id === selectedActivityId ? 6 : 3.5,
            offset: (dayIndex - (days.length - 1) / 2) * 2.5 + (activityIndex - (transport.length - 1) / 2) * 1.1,
          },
          geometry: { type: "LineString", coordinates: segment.geometry! },
        })
      }
    }
  }
  return { type: "FeatureCollection", features }
}
