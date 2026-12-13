import type { Feature, FeatureCollection, LineString, Point as GeoJSONPoint } from "geojson"
import type { DayPlan, Segment, TransitStop } from "./model"
import type { Locale } from "./labels"

export type MapCoordinate = [longitude: number, latitude: number]

export interface MapRouteProperties {
  routeId: string
  legId?: string
  activityId?: string
  scenarioRole?: "active" | "baseline"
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

export interface MapTransitStopProperties {
  stopId: string
  routeId: string
  legId?: string
  activityId?: string
  segmentId: string
  dayId: string
  mode: string
  sequence: number
  endpointRole: "boarding" | "exit" | null
  name: string
  scope: "journey" | "source-route"
  coordinateQuality: TransitStop["coordinateQuality"]
  sourceName: string | null
  sourceUrl: string | null
  sourceRevision: string | null
  attribution: string | null
  license: string | null
  color: string
  selected: boolean
  scenarioRole: "active" | "baseline"
}

export function transitStopDisplayName(stop: TransitStop, locale: Locale): string {
  if (locale === "ko") return stop.koreanName || stop.localName || stop.englishName || stop.name
  return stop.englishName || stop.name
}

/** Returns the transit stops this journey segment actually uses, when the endpoints are sourced. */
export function journeyTransitStopsForSegment(segment: Segment): TransitStop[] {
  if (segment.transitStops?.length) return [...segment.transitStops].sort((left, right) => left.sequence - right.sequence)
  const relation = segment.routeRelation
  const range = relation?.journeyStopRange
  if (!relation || !range) return []
  const stops = [...(relation.transitStops ?? [])].sort((left, right) => left.sequence - right.sequence)
  const fromIndex = stops.findIndex((stop) => stop.id === range.fromStopId)
  const toIndex = stops.findIndex((stop) => stop.id === range.toStopId)
  if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return []
  const selected = fromIndex < toIndex
    ? stops.slice(fromIndex, toIndex + 1)
    : stops.slice(toIndex, fromIndex + 1).reverse()
  return selected.map((stop, index) => ({ ...stop, sequence: index + 1 }))
}

const routePalette = ["#51708b", "#9c624f", "#707a55", "#826d99", "#a08045", "#4b8584", "#a45d76", "#6e77a5", "#86704a", "#4d7780", "#9a6557"]
const modePalette: Record<string, string> = {
  walk: "#436b8a", rail: "#9c624f", metro: "#5c7a49", bus: "#80649a", shuttle: "#347c79",
  ropeway: "#a07b35", ferry: "#4b70a0", flight: "#a65472", bike: "#4e7c59", drive: "#73624d",
  car: "#73624d", taxi: "#b15e43", transfer: "#626b70", unknown: "#777b7e",
}

export function mapModeColor(mode: string): string {
  return modePalette[mode] ?? modePalette.unknown
}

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

function minutesOfDay(value: string | null | undefined): number | null {
  if (!value || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return null
  const [hours, minutes] = value.split(":").map(Number)
  return hours * 60 + minutes
}

function isUnrecordedConnector(segment: Segment): boolean {
  return segment.mode === "unknown"
    && segment.kind === "transfer"
    && segment.geometryQuality === "unknown"
    && !segment.geometry
    && !segment.departure
    && !segment.arrival
    && !segment.boardAt
    && !segment.exitAt
}

export function routeJourneyLabel(segments: Segment[], locale: Locale): string {
  if (!segments.length || segments.every(isUnrecordedConnector)) {
    return locale === "ko" ? "이동 정보 미기록" : "Journey not recorded"
  }
  const modes: Record<string, string> = locale === "ko"
    ? { walk: "도보", rail: "철도", metro: "지하철", bus: "버스", shuttle: "셔틀", ropeway: "로프웨이", ferry: "페리", flight: "항공", bike: "자전거", drive: "운전", car: "차량", taxi: "택시", transfer: "환승", unknown: "수단 미확인" }
    : { walk: "Walk", rail: "Rail", metro: "Metro", bus: "Bus", shuttle: "Shuttle", ropeway: "Ropeway", ferry: "Ferry", flight: "Flight", bike: "Bike", drive: "Drive", car: "Car", taxi: "Taxi", transfer: "Transfer", unknown: "Mode unknown" }
  const kinds: Record<string, string> = locale === "ko"
    ? { ride: "이동", walk: "도보 구간", wait: "대기", transfer: "환승", buffer: "여유", unknown: "구간 미확인" }
    : { ride: "ride", walk: "walk", wait: "wait", transfer: "transfer", buffer: "buffer", unknown: "segment unknown" }
  return segments.map((segment) => isUnrecordedConnector(segment)
    ? (locale === "ko" ? "이동 정보 미기록" : "Journey not recorded")
    : [modes[segment.mode] ?? segment.mode, kinds[segment.kind] ?? segment.kind].filter(Boolean).join(" · ")
  ).join(" + ")
}

function lineDistance(from: MapCoordinate, to: MapCoordinate) {
  const radians = Math.PI / 180
  const latitudeDelta = (to[1] - from[1]) * radians
  const longitudeDelta = (to[0] - from[0]) * radians
  const meanLatitude = ((from[1] + to[1]) / 2) * radians
  return Math.hypot(latitudeDelta, longitudeDelta * Math.cos(meanLatitude))
}

/** Returns a plan-time cursor only when both time bounds and forward direction are explicit. */
export function plannedPositionOnRoute(
  coordinates: MapCoordinate[] | null,
  departure: string | null | undefined,
  arrival: string | null | undefined,
  minute: number,
  directionKnown: boolean,
): MapCoordinate | null {
  const start = minutesOfDay(departure)
  const end = minutesOfDay(arrival)
  if (!coordinates || coordinates.length < 2 || start === null || end === null || end <= start || minute < start || minute > end || !directionKnown) return null
  const lengths = coordinates.slice(1).map((coordinate, index) => lineDistance(coordinates[index], coordinate))
  const total = lengths.reduce((sum, length) => sum + length, 0)
  if (!Number.isFinite(total) || total <= 0) return null
  let remaining = total * ((minute - start) / (end - start))
  for (let index = 0; index < lengths.length; index += 1) {
    const length = lengths[index]
    if (remaining <= length || index === lengths.length - 1) {
      const fraction = length > 0 ? Math.min(1, Math.max(0, remaining / length)) : 0
      const [fromLng, fromLat] = coordinates[index]
      const [toLng, toLat] = coordinates[index + 1]
      return [fromLng + (toLng - fromLng) * fraction, fromLat + (toLat - fromLat) * fraction]
    }
    remaining -= length
  }
  return coordinates.at(-1) ?? null
}

export function plannedPlaybackPosition(
  segments: Array<{
    segment: Segment
    departure: string | null
    arrival: string | null
    directionKnown: boolean
  }>,
  minute: number,
): { coordinate: MapCoordinate; segment: Segment } | null {
  let active: { coordinate: MapCoordinate; segment: Segment; departureMinute: number } | null = null
  for (const item of segments) {
    const departureMinute = minutesOfDay(item.departure)
    if (departureMinute === null) continue
    const coordinate = plannedPositionOnRoute(
      mapSegmentCoordinates(item.segment),
      item.departure,
      item.arrival,
      minute,
      item.directionKnown,
    )
    if (coordinate && (active === null || departureMinute > active.departureMinute)) {
      active = { coordinate, segment: item.segment, departureMinute }
    }
  }
  return active ? { coordinate: active.coordinate, segment: active.segment } : null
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
  const unrecordedConnector = isUnrecordedConnector(segment)
  const mode = unrecordedConnector ? (locale === "ko" ? "이동 정보 미기록" : "Journey not recorded") : locale === "ko"
    ? ({ rail: "철도", metro: "지하철", bus: "버스", walk: "도보", car: "차량", ferry: "페리", ropeway: "로프웨이", shuttle: "셔틀", unknown: "수단 미확인", bike: "자전거", drive: "차량", flight: "항공", taxi: "택시", transfer: "환승" } as Record<string, string>)[segment.mode] ?? segment.mode
    : ({ rail: "Rail", metro: "Metro", bus: "Bus", walk: "Walk", car: "Car", ferry: "Ferry", ropeway: "Ropeway", shuttle: "Shuttle", unknown: "Mode unknown", bike: "Bike", drive: "Drive", flight: "Flight", taxi: "Taxi", transfer: "Transfer" } as Record<string, string>)[segment.mode] ?? segment.mode
  const kind = unrecordedConnector ? "" : locale === "ko"
    ? ({ ride: "이동", walk: "도보 구간", wait: "대기", transfer: "환승", buffer: "여유 시간", unknown: "구간 미확인" } as const)[segment.kind] ?? segment.kind
    : ({ ride: "ride", walk: "walk", wait: "wait", transfer: "transfer", buffer: "buffer", unknown: "segment unknown" } as const)[segment.kind] ?? segment.kind
  const status = routeSegmentGeometryLabel(segment, locale)
  const duration = unrecordedConnector ? "" : segment.durationMinutes === null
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
  const listedDistance = segment.distanceKm === null ? "" : `${segment.distanceKm.toFixed(1)} km listed`
  const modeledGeometry = segment.geometryDistanceKm === null || segment.geometryDistanceKm === undefined ? "" : `${segment.geometryDistanceKm.toFixed(1)} km modeled line`
  const modeledDuration = segment.geometryDurationMinutes === null || segment.geometryDurationMinutes === undefined ? "" : `${Math.round(segment.geometryDurationMinutes)} min modeled`
  const boarding = [segment.boardAt ? `board ${segment.boardAt}` : "", segment.exitAt ? `exit ${segment.exitAt}` : ""].filter(Boolean).join(" · ")
  return [mode, kind, status, time, duration, listedDistance, modeledGeometry, modeledDuration, boarding].filter(Boolean).join(" · ")
}

function segmentsForDay(day: DayPlan) {
  return [
    ...day.legs.flatMap((leg) => leg.segments),
    ...day.activities.filter((activity) => activity.status !== "skipped").flatMap((activity) => activity.segments ?? []),
  ]
}

/** Maps place pins to their first grounded itinerary activity number, scoped to its day. */
export function mapStopOrderByPlaceId(days: DayPlan[]): Map<string, { dayId: string; order: number; visits: { dayId: string; order: number }[] }> {
  const order = new Map<string, { dayId: string; order: number; visits: { dayId: string; order: number }[] }>()
  const include = (placeId: string | null | undefined, dayId: string, activityOrder: number) => {
    if (!placeId || activityOrder < 1) return
    const existing = order.get(placeId)
    if (!existing) {
      order.set(placeId, { dayId, order: activityOrder, visits: [{ dayId, order: activityOrder }] })
      return
    }
    if (!existing.visits.some((visit) => visit.dayId === dayId && visit.order === activityOrder)) existing.visits.push({ dayId, order: activityOrder })
  }

  for (const day of days) {
    const activityOrderById = new Map(day.activities.flatMap((activity, index) => activity.status === "skipped" ? [] : [[activity.id, index + 1] as const]))
    for (const [index, activity] of day.activities.entries()) {
      if (activity.status === "skipped") continue
      const activityOrder = index + 1
      include(activity.placeId, day.id, activityOrder)
      // A transport activity is one numbered itinerary item, even if it has several segments.
      include(activity.transport?.fromPlaceId, day.id, activityOrder)
      include(activity.transport?.toPlaceId, day.id, activityOrder)
      const firstActivitySegment = activity.segments?.[0]
      const lastActivitySegment = activity.segments?.at(-1)
      if (firstActivitySegment) include(firstActivitySegment.fromPlaceId, day.id, activityOrder)
      if (lastActivitySegment) include(lastActivitySegment.toPlaceId, day.id, activityOrder)
    }

    for (const leg of day.legs) {
      const originOrder = activityOrderById.get(leg.fromActivityId)
      const destinationOrder = activityOrderById.get(leg.toActivityId)
      const firstSegment = leg.segments[0]
      const lastSegment = leg.segments.at(-1)
      if (firstSegment) include(firstSegment.fromPlaceId, day.id, originOrder ?? 0)
      if (lastSegment) include(lastSegment.toPlaceId, day.id, destinationOrder ?? 0)
    }
  }
  return order
}

export function routeGeometryCoverage(days: DayPlan[], modeFilter: ReadonlySet<string> | null = null) {
  const segments = days.flatMap(segmentsForDay).filter((segment) => segment.kind !== "wait" && segment.kind !== "buffer" && (modeFilter === null || modeFilter.has(segment.mode)))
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

export function buildMapRouteFeatures(days: DayPlan[], selectedLegId: string | null, selectedActivityId: string | null, paletteDays: DayPlan[] = days, scenarioRole: "active" | "baseline" = "active", colorBy: "day" | "mode" = "day", selectedSegmentId: string | null = null): FeatureCollection<LineString, MapRouteProperties> {
  const features: Feature<LineString, MapRouteProperties>[] = []
  for (const day of days) {
    const paletteIndex = Math.max(0, paletteDays.findIndex((item) => item.id === day.id))
    const visibleDayIndex = days.findIndex((item) => item.id === day.id)
    const dayColor = routePalette[paletteIndex % routePalette.length]
    for (const [legIndex, leg] of day.legs.entries()) {
      const drawable = usableSegments(leg.segments)
      for (const { segment, segmentIndex } of drawable) {
        features.push({
          type: "Feature",
          id: `${scenarioRole}:${leg.id}:${segment.id}`,
          properties: {
            routeId: leg.id,
            ...(scenarioRole === "active" ? { legId: leg.id } : {}),
            scenarioRole,
            segmentId: segment.id,
            segmentIndex,
            segmentCount: leg.segments.length,
            dayId: day.id,
            mode: segment.mode,
            kind: segment.kind,
            geometryQuality: segment.geometryQuality,
            directional: geometryHasForwardDirection(segment),
            color: colorBy === "mode" ? mapModeColor(segment.mode) : dayColor,
            weight: segment.id === selectedSegmentId ? 8 : leg.id === selectedLegId ? 6 : 3.5,
            offset: (visibleDayIndex - (days.length - 1) / 2) * 2.5 + (legIndex - (day.legs.length - 1) / 2) * 1.4 + (scenarioRole === "baseline" ? 4 : 0),
          },
          geometry: { type: "LineString", coordinates: segment.geometry! },
        })
      }
    }
    const segmentActivities = day.activities.filter((activity) => activity.status !== "skipped" && (activity.transport || activity.segments?.length))
    for (const [activityIndex, activity] of segmentActivities.entries()) {
      const activitySegments = activity.segments ?? []
      for (const { segment, segmentIndex } of usableSegments(activitySegments)) {
        features.push({
          type: "Feature",
          id: `${scenarioRole}:activity-route:${activity.id}:${segment.id}`,
          properties: {
            routeId: activity.id,
            ...(scenarioRole === "active" ? { activityId: activity.id } : {}),
            scenarioRole,
            segmentId: segment.id,
            segmentIndex,
            segmentCount: activitySegments.length,
            dayId: day.id,
            mode: segment.mode,
            kind: segment.kind,
            geometryQuality: segment.geometryQuality,
            directional: geometryHasForwardDirection(segment),
            color: colorBy === "mode" ? mapModeColor(segment.mode) : dayColor,
            weight: segment.id === selectedSegmentId ? 8 : activity.id === selectedActivityId ? 6 : 3.5,
            offset: (visibleDayIndex - (days.length - 1) / 2) * 2.5 + (activityIndex - (segmentActivities.length - 1) / 2) * 1.1 + (scenarioRole === "baseline" ? 4 : 0),
          },
          geometry: { type: "LineString", coordinates: segment.geometry! },
        })
      }
    }
  }
  return { type: "FeatureCollection", features }
}

export function buildMapTransitStopFeatures(
  days: DayPlan[],
  selectedLegId: string | null,
  selectedActivityId: string | null,
  paletteDays: DayPlan[] = days,
  scenarioRole: "active" | "baseline" = "active",
  colorBy: "day" | "mode" = "day",
  locale: Locale = "en",
  selectedSegmentId: string | null = null,
): FeatureCollection<GeoJSONPoint, MapTransitStopProperties> {
  const features: Feature<GeoJSONPoint, MapTransitStopProperties>[] = []
  for (const day of days) {
    const paletteIndex = Math.max(0, paletteDays.findIndex((item) => item.id === day.id))
    const dayColor = routePalette[paletteIndex % routePalette.length]
    const add = (segment: Segment, routeId: string, stops: TransitStop[], scope: MapTransitStopProperties["scope"], legId?: string, activityId?: string) => {
      const orderedStops = [...stops].sort((left, right) => left.sequence - right.sequence)
      for (const [index, stop] of orderedStops.entries()) {
        const coordinate = stop.coordinate
        if (stop.coordinateQuality === "unknown" || !coordinate || !Number.isFinite(coordinate[0]) || !Number.isFinite(coordinate[1]) || coordinate[0] < -180 || coordinate[0] > 180 || coordinate[1] < -90 || coordinate[1] > 90) continue
        const endpointRole = scope === "journey"
          ? index === 0 ? "boarding" : index === orderedStops.length - 1 ? "exit" : null
          : null
        features.push({
          type: "Feature",
          id: `${scenarioRole}:${day.id}:${segment.id}:${scope}:${stop.id}`,
          properties: {
            stopId: stop.id,
            routeId,
            ...(scenarioRole === "active" && legId ? { legId } : {}),
            ...(scenarioRole === "active" && activityId ? { activityId } : {}),
            segmentId: segment.id,
            dayId: day.id,
            mode: segment.mode,
            sequence: stop.sequence,
            endpointRole,
            name: transitStopDisplayName(stop, locale),
            scope,
            coordinateQuality: stop.coordinateQuality,
            sourceName: stop.sourceName,
            sourceUrl: stop.sourceUrl,
            sourceRevision: stop.sourceRevision,
            attribution: stop.attribution,
            license: stop.license,
            color: colorBy === "mode" ? mapModeColor(segment.mode) : dayColor,
            selected: selectedSegmentId
              ? segment.id === selectedSegmentId
              : legId === selectedLegId || activityId === selectedActivityId,
            scenarioRole,
          },
          geometry: { type: "Point", coordinates: coordinate },
        })
      }
    }

    for (const leg of day.legs) for (const segment of leg.segments) {
      const journeyStops = journeyTransitStopsForSegment(segment)
      if (journeyStops?.length) add(segment, leg.id, journeyStops, "journey", leg.id)
      else add(segment, leg.id, segment.routeRelation?.transitStops ?? [], "source-route", leg.id)
    }
    for (const activity of day.activities) {
      if (activity.status === "skipped") continue
      for (const segment of activity.segments ?? []) {
        const journeyStops = journeyTransitStopsForSegment(segment)
        if (journeyStops?.length) add(segment, activity.id, journeyStops, "journey", undefined, activity.id)
        else add(segment, activity.id, segment.routeRelation?.transitStops ?? [], "source-route", undefined, activity.id)
      }
    }
  }
  return { type: "FeatureCollection", features }
}
