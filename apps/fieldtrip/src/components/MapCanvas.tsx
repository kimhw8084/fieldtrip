import { useEffect, useMemo, useRef, useState } from "react"
import { ChevronDown, Download, LocateFixed, RefreshCw } from "lucide-react"
import { addProtocol, AttributionControl, LngLatBounds, Map as MapLibreMap, Marker, NavigationControl, Point as MapPoint, setWorkerUrl, type FilterSpecification, type GeoJSONSource, type MapLayerMouseEvent, type MapMouseEvent, type StyleSpecification } from "maplibre-gl"
import mapWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url"
import { PMTiles, Protocol } from "pmtiles"
import type { Feature, FeatureCollection, Point as GeoJSONPoint } from "geojson"
import type { DayPlan, Place } from "@/domain/model"
import { selectedRouteCoordinates, type MapCoordinate } from "@/domain/map-camera"
import { buildMapRouteFeatures, buildMapTransitStopFeatures, journeyTransitStopsForSegment, mapModeColor, mapSegmentCoordinates, mapStopOrderByPlaceId, plannedPlaybackPosition, routeGeometryCoverage, routeSegmentGeometryLabel, routeSegmentSummary, transitStopDisplayName } from "@/domain/map-routes"
import { connectionTiming } from "@/domain/schedule"
import type { OfflineMapPack } from "@/lib/database"
import { IndexedDbPackSource } from "@/lib/offline-pmtiles"
import { label, type Locale } from "@/domain/labels"

type Props = {
  day: DayPlan
  playbackDay?: DayPlan | null
  contextDays?: DayPlan[]
  allDays?: DayPlan[]
  comparisonDays?: DayPlan[]
  layoutKey: string
  places: Place[]
  selectedActivityId: string | null
  selectedLegId: string | null
  selectedSegmentId: string | null
  playbackTime: number
  dark: boolean
  locale: Locale
  offlineMapPack: OfflineMapPack | null
  onlineBasemap: boolean
  coordinatePicking: boolean
  previewCoordinate: [number, number] | null
  onOfflinePackError: (pack: OfflineMapPack, message: string) => void
  onSelectActivity: (id: string, dayId?: string) => void
  onSelectLeg: (id: string, dayId?: string) => void
  onSelectSegment: (id: string, dayId: string) => void
  onSelectDay: (dayId: string) => void
  onPickCoordinate: (coordinate: [number, number]) => void
  onMapCenterChange: (coordinate: [number, number]) => void
  onOpenOfflineMaps: () => void
  onVisibleDaysChange?: (sourceDayKey: string, dayIds: string[]) => void
}

const ONLINE_MAP_STYLE = "https://tiles.openfreemap.org/styles/positron"
const DARK_ONLINE_MAP_STYLE = "https://tiles.openfreemap.org/styles/dark"
let offlineProtocol: Protocol | null = null
setWorkerUrl(mapWorkerUrl)

function routeModeFilter(modes: string[] | null): FilterSpecification | undefined {
  if (modes === null) return undefined
  if (modes.length === 0) return ["==", 1, 0]
  return ["in", ["get", "mode"], ["literal", modes]]
}

function routeFilter(base: FilterSpecification, modes: string[] | null): FilterSpecification {
  const modeFilter = routeModeFilter(modes)
  return modeFilter ? ["all", base, modeFilter] as unknown as FilterSpecification : base
}

function focusedPlaceOffset(map: MapLibreMap, layoutKey: string): [number, number] {
  if (layoutKey !== "today" || !window.matchMedia("(max-width: 720px)").matches) return [0, 0]
  const mapBounds = map.getContainer().getBoundingClientRect()
  const sheetTop = document.querySelector<HTMLElement>("#plan-pane")?.getBoundingClientRect().top ?? mapBounds.bottom
  const visibleBottom = Math.max(mapBounds.top, Math.min(mapBounds.bottom, sheetTop))
  const coveredHeight = Math.max(0, mapBounds.bottom - visibleBottom)
  return [0, -coveredHeight / 2]
}

function modeLabel(mode: string, locale: Locale) {
  const labels: Record<string, [string, string]> = {
    walk: ["Walk", "도보"], rail: ["Rail", "철도"], metro: ["Metro", "지하철"], bus: ["Bus", "버스"], car: ["Car", "차량"], drive: ["Drive", "운전"], taxi: ["Taxi", "택시"], ferry: ["Ferry", "페리"], flight: ["Flight", "항공"], ropeway: ["Ropeway", "로프웨이"], shuttle: ["Shuttle", "셔틀"], bike: ["Bike", "자전거"], transfer: ["Transfer", "환승"], unknown: ["Unknown", "미확인"],
  }
  return labels[mode]?.[locale === "ko" ? 1 : 0] ?? mode
}

function segmentKindLabel(kind: string, locale: Locale) {
  const labels: Record<string, [string, string]> = {
    walk: ["Walk", "도보"], ride: ["Ride", "이동"], wait: ["Wait", "대기"], transfer: ["Transfer", "환승"], buffer: ["Buffer", "여유 시간"], unknown: ["Segment unknown", "구간 미확인"],
  }
  return labels[kind]?.[locale === "ko" ? 1 : 0] ?? kind
}

function segmentHeadingLabel(mode: string, kind: string, locale: Locale) {
  const modeText = modeLabel(mode, locale)
  return mode === kind ? modeText : `${modeText} · ${segmentKindLabel(kind, locale)}`
}

function validMapPoint(value: unknown): value is MapCoordinate {
  return Array.isArray(value)
    && value.length >= 2
    && typeof value[0] === "number"
    && typeof value[1] === "number"
    && Number.isFinite(value[0])
    && Number.isFinite(value[1])
    && value[0] >= -180 && value[0] <= 180
    && value[1] >= -90 && value[1] <= 90
}

function connectOffsetMarkerToPoint(map: MapLibreMap, marker: Marker, coordinate: MapCoordinate, displayCoordinate: MapCoordinate) {
  const element = marker.getElement()
  const target = map.project(coordinate)
  const display = map.project(displayCoordinate)
  const deltaX = target.x - display.x
  const deltaY = target.y - display.y
  const distance = Math.hypot(deltaX, deltaY)
  const unitX = distance ? deltaX / distance : 0
  const unitY = distance ? deltaY / distance : 0
  const bounds = element.getBoundingClientRect()
  const edgeDistance = Math.min(
    Math.abs(unitX) > 0.001 ? bounds.width / 2 / Math.abs(unitX) : Number.POSITIVE_INFINITY,
    Math.abs(unitY) > 0.001 ? bounds.height / 2 / Math.abs(unitY) : Number.POSITIVE_INFINITY,
  )
  const lineLength = Math.max(0, distance - edgeDistance - 8)
  element.style.setProperty("--transfer-leader-x", `${unitX * edgeDistance}px`)
  element.style.setProperty("--transfer-leader-y", `${unitY * edgeDistance}px`)
  element.style.setProperty("--transfer-leader-angle", `${Math.atan2(deltaY, deltaX)}rad`)
  element.style.setProperty("--transfer-leader-length", `${lineLength}px`)
  element.dataset.leaderLength = String(Math.round(lineLength))
}

function routeLayers(dark: boolean, visibleModes: string[] | null = null): NonNullable<StyleSpecification["layers"]> {
  const verified = ["==", ["get", "geometryQuality"], "verified"] as FilterSpecification
  const reference = ["==", ["get", "geometryQuality"], "reference"] as FilterSpecification
  const schematic = ["==", ["get", "geometryQuality"], "schematic"] as FilterSpecification
  const routeQuality = ["any", verified, reference] as FilterSpecification
  const directedQuality = ["all", ["==", ["get", "directional"], true], routeQuality] as FilterSpecification
  const baselineQuality = ["any", verified, reference, schematic] as FilterSpecification
  const activeFilter = (base: FilterSpecification) => ["all", ["!=", ["get", "scenarioRole"], "baseline"], base] as unknown as FilterSpecification
  return [
    { id: "route-baseline", type: "line", source: "routes", filter: routeFilter(["all", ["==", ["get", "scenarioRole"], "baseline"], baselineQuality] as unknown as FilterSpecification, visibleModes), layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": dark ? "#a8abad" : "#777b7e", "line-width": 2.5, "line-offset": ["get", "offset"], "line-dasharray": [1, 2], "line-opacity": 0.58 } },
    { id: "route-casing", type: "line", source: "routes", filter: routeFilter(activeFilter(routeQuality), visibleModes), paint: { "line-color": dark ? "#f0f1ef" : "#ffffff", "line-width": ["+", ["get", "weight"], 3], "line-offset": ["get", "offset"], "line-opacity": 0.9 } },
    { id: "route-lines-verified", type: "line", source: "routes", filter: routeFilter(activeFilter(verified), visibleModes), layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": ["get", "color"], "line-width": ["get", "weight"], "line-offset": ["get", "offset"], "line-opacity": 1 } },
    { id: "route-lines-reference", type: "line", source: "routes", filter: routeFilter(activeFilter(reference), visibleModes), layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": ["get", "color"], "line-width": ["get", "weight"], "line-offset": ["get", "offset"], "line-dasharray": [2, 1.4], "line-opacity": 0.88 } },
    { id: "route-lines-schematic", type: "line", source: "routes", filter: routeFilter(activeFilter(schematic), visibleModes), layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": dark ? "#9b9da0" : "#777a7c", "line-width": ["get", "weight"], "line-offset": ["get", "offset"], "line-dasharray": [0.7, 2.2], "line-opacity": 0.76 } },
    { id: "route-arrows", type: "symbol", source: "routes", filter: routeFilter(activeFilter(directedQuality), visibleModes), layout: { "symbol-placement": "line", "symbol-spacing": 160, "icon-image": "fieldtrip-arrow", "icon-size": 0.72, "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-ignore-placement": true } },
  ]
}

function transitStopLayers(dark: boolean, visibleModes: string[] | null = null): NonNullable<StyleSpecification["layers"]> {
  const active = ["==", ["get", "scenarioRole"], "active"] as FilterSpecification
  const baseline = ["==", ["get", "scenarioRole"], "baseline"] as FilterSpecification
  const selected = ["==", ["get", "selected"], true] as FilterSpecification
  const journey = ["==", ["get", "scope"], "journey"] as FilterSpecification
  const sourceRoute = ["==", ["get", "scope"], "source-route"] as FilterSpecification
  return [
    { id: "transit-stop-baseline", type: "circle", source: "transit-stops", filter: routeFilter(["all", baseline, journey] as unknown as FilterSpecification, visibleModes), paint: { "circle-color": dark ? "#aeb0b1" : "#717679", "circle-radius": 4, "circle-stroke-color": dark ? "#202326" : "#ffffff", "circle-stroke-width": 1.5, "circle-opacity": 0.64 } },
    { id: "transit-stop-source-baseline", type: "circle", source: "transit-stops", filter: routeFilter(["all", baseline, sourceRoute] as unknown as FilterSpecification, visibleModes), paint: { "circle-color": "rgba(255,255,255,0)", "circle-radius": 4.5, "circle-stroke-color": dark ? "#bfc1c2" : "#62676a", "circle-stroke-width": 1.5, "circle-opacity": 0.68 } },
    { id: "transit-stop-points", type: "circle", source: "transit-stops", filter: routeFilter(["all", active, journey] as unknown as FilterSpecification, visibleModes), paint: { "circle-color": ["get", "color"], "circle-radius": ["case", ["in", ["get", "endpointRole"], ["literal", ["boarding", "exit"]]], ["case", ["get", "selected"], 10, 8], ["case", ["get", "selected"], 8, 6.5]], "circle-stroke-color": dark ? "#17191b" : "#ffffff", "circle-stroke-width": ["case", ["in", ["get", "endpointRole"], ["literal", ["boarding", "exit"]]], 3, ["case", ["get", "selected"], 2.5, 1.8]], "circle-opacity": ["case", ["==", ["get", "coordinateQuality"], "verified"], 0.96, 0.3] } },
    { id: "transit-stop-source-points", type: "circle", source: "transit-stops", filter: routeFilter(["all", active, sourceRoute, selected] as unknown as FilterSpecification, visibleModes), paint: { "circle-color": "rgba(255,255,255,0)", "circle-radius": 8.5, "circle-stroke-color": ["get", "color"], "circle-stroke-width": 2.5, "circle-opacity": ["case", ["==", ["get", "coordinateQuality"], "verified"], 0.96, 0.88] } },
    { id: "transit-stop-sequence", type: "symbol", source: "transit-stops", filter: routeFilter(["all", active, journey] as unknown as FilterSpecification, visibleModes), layout: { "text-field": ["case", ["in", ["get", "endpointRole"], ["literal", ["boarding", "exit"]]], "", ["to-string", ["get", "sequence"]]], "text-font": ["Noto Sans Regular"], "text-size": 9, "text-allow-overlap": false, "text-ignore-placement": false, "text-padding": 2 }, paint: { "text-color": dark ? "#ffffff" : "#ffffff", "text-halo-color": ["get", "color"], "text-halo-width": 1.1 } },
    { id: "transit-stop-source-sequence", type: "symbol", source: "transit-stops", filter: routeFilter(["all", active, sourceRoute, selected] as unknown as FilterSpecification, visibleModes), layout: { "text-field": ["to-string", ["get", "sequence"]], "text-font": ["Noto Sans Regular"], "text-size": 8, "text-allow-overlap": false, "text-ignore-placement": false, "text-padding": 2 }, paint: { "text-color": dark ? "#ffffff" : "#ffffff", "text-halo-color": dark ? "#24282b" : "#42474a", "text-halo-width": 1.2 } },
    { id: "transit-stop-selected-label", type: "symbol", source: "transit-stops", minzoom: 13, filter: routeFilter(["all", active, selected, journey] as unknown as FilterSpecification, visibleModes), layout: { "text-field": ["get", "name"], "text-font": ["Noto Sans Regular"], "text-size": 11, "text-variable-anchor": ["top", "bottom", "left", "right"], "text-offset": [0, 0.8], "text-allow-overlap": false, "text-ignore-placement": false, "text-padding": 4, "text-optional": true }, paint: { "text-color": dark ? "#f6f6f2" : "#202326", "text-halo-color": dark ? "#17191b" : "#ffffff", "text-halo-width": 1.6 } },
  ] as NonNullable<StyleSpecification["layers"]>
}

function addOnlineRouteOverlay(map: MapLibreMap, data: FeatureCollection, stopData: FeatureCollection, dark: boolean) {
  if (!map.getSource("routes")) map.addSource("routes", { type: "geojson", data })
  if (!map.getSource("transit-stops")) map.addSource("transit-stops", { type: "geojson", data: stopData })
  if (!map.hasImage("fieldtrip-arrow")) map.addImage("fieldtrip-arrow", makeArrowImage(), { pixelRatio: 2 })
  const firstSymbolLayer = map.getStyle().layers?.find((layer) => layer.type === "symbol")?.id
  for (const layer of routeLayers(dark)) {
    if (!map.getLayer(layer.id)) map.addLayer(layer, firstSymbolLayer)
  }
  for (const layer of transitStopLayers(dark)) if (!map.getLayer(layer.id)) map.addLayer(layer)
}

function installProtocol(pack: OfflineMapPack, onCorruption: (message: string) => void) {
  if (!offlineProtocol) {
    offlineProtocol = new Protocol()
    addProtocol("pmtiles", offlineProtocol.tile)
  }
  offlineProtocol.add(new PMTiles(new IndexedDbPackSource(pack, onCorruption)))
}

const routePalette = ["#51708b", "#9c624f", "#707a55", "#826d99", "#a08045", "#4b8584", "#a45d76", "#6e77a5", "#86704a", "#4d7780", "#9a6557"]

function measureRouteLabel(label: string, className = "map-route-label") {
  const element = document.createElement("div")
  element.className = className
  element.textContent = label
  element.style.position = "fixed"
  element.style.left = "-10000px"
  element.style.top = "0"
  element.style.visibility = "hidden"
  element.style.pointerEvents = "none"
  document.body.append(element)
  const bounds = element.getBoundingClientRect()
  element.remove()
  return { halfWidth: bounds.width / 2 + 2, halfHeight: bounds.height / 2 + 2 }
}

function routeLabelFitsViewport(element: HTMLElement, map: MapLibreMap) {
  const mapBounds = map.getContainer().getBoundingClientRect()
  const labelBounds = element.getBoundingClientRect()
  if (labelBounds.left < mapBounds.left || labelBounds.top < mapBounds.top || labelBounds.right > mapBounds.right || labelBounds.bottom > mapBounds.bottom) return false
  const obstacles = Array.from(document.querySelectorAll<HTMLElement>(".map-top-controls, .map-provider-note, .map-status, .map-route-tray, .time-scrubber, .map-focus-button, .maplibregl-ctrl, .map-place-hit, #plan-pane, .inspector, .map-route-label"))
    .filter((obstacle) => obstacle !== element)
    .filter((obstacle) => {
      const style = getComputedStyle(obstacle)
      return style.display !== "none" && style.visibility !== "hidden" && !obstacle.hasAttribute("hidden")
    })
  return obstacles.every((obstacle) => {
    const bounds = obstacle.getBoundingClientRect()
    return !bounds.width || !bounds.height || labelBounds.left >= bounds.right || labelBounds.right <= bounds.left || labelBounds.top >= bounds.bottom || labelBounds.bottom <= bounds.top
  })
}

function collisionSafeLabelAnchor(map: MapLibreMap | undefined, anchor: [number, number], before: [number, number], after: [number, number], places: Place[], label: string, occupiedLabels: [number, number][] = [], measurementClass = "map-route-label"): [number, number] | null {
  if (!map) return anchor
  const mapRect = map.getContainer().getBoundingClientRect()
  const center = map.project(anchor)
  const beforePoint = map.project(before)
  const afterPoint = map.project(after)
  const dx = afterPoint.x - beforePoint.x
  const dy = afterPoint.y - beforePoint.y
  const length = Math.hypot(dx, dy) || 1
  const hasRouteDirection = Math.hypot(dx, dy) > 1
  const normalX = -dy / length
  const normalY = dx / length
  const { halfWidth, halfHeight } = measureRouteLabel(label, measurementClass)
  const placeOffsets = collisionOffsets(map, places)
  const markerPoints = places.map((place, index) => {
    const position = map.project(place.coordinate!)
    return new MapPoint(position.x + placeOffsets[index][0], position.y + placeOffsets[index][1])
  })
  const markerBoxes = Array.from(map.getContainer().querySelectorAll<HTMLElement>(".map-place-hit")).map((element) => {
    const bounds = element.getBoundingClientRect()
    return { left: bounds.left - mapRect.left, right: bounds.right - mapRect.left, top: bounds.top - mapRect.top, bottom: bounds.bottom - mapRect.top }
  })
  const occupiedPoints = occupiedLabels.map((coordinate) => map.project(coordinate))
  const overlayBoxes = [".map-top-controls", ".map-provider-note", ".map-status", ".map-route-tray", ".time-scrubber", ".map-focus-button", ".maplibregl-ctrl-top-right", ".maplibregl-ctrl-bottom-right", "#plan-pane", ".inspector"]
    .flatMap((selector) => {
      const element = document.querySelector<HTMLElement>(selector)
      if (!element || getComputedStyle(element).display === "none" || getComputedStyle(element).visibility === "hidden") return []
      const bounds = element.getBoundingClientRect()
      if (bounds.width === 0 || bounds.height === 0) return []
      return [{ left: bounds.left - mapRect.left, right: bounds.right - mapRect.left, top: bounds.top - mapRect.top, bottom: bounds.bottom - mapRect.top }]
    })
  const offsets: [number, number][] = [[0, 0]]
  for (const radius of [36, 56, 76, 96, 128, 160, 192]) {
    for (let step = 0; step < 8; step += 1) {
      const angle = (Math.PI * 2 * step) / 8
      offsets.push([Math.cos(angle) * radius, Math.sin(angle) * radius])
    }
  }
  offsets.push(...[48, -48, 72, -72, 96, -96, 120, -120].map((distance) => [normalX * distance, normalY * distance] as [number, number]))
  const score = ([offsetX, offsetY]: [number, number]) => {
    const x = center.x + offsetX
    const y = center.y + offsetY
    const overlayPenalty = overlayBoxes.some((box) => x + halfWidth >= box.left && x - halfWidth <= box.right && y + halfHeight >= box.top && y - halfHeight <= box.bottom)
      || x - halfWidth < 4 || x + halfWidth > mapRect.width - 4 || y - halfHeight < 4 || y + halfHeight > mapRect.height - 4 ? 10_000 : 0
    const markerClearance = markerPoints.length ? Math.min(...markerPoints.map((marker) => {
      const gapX = Math.max(0, Math.abs(marker.x - x) - halfWidth)
      const gapY = Math.max(0, Math.abs(marker.y - y) - halfHeight)
      return Math.hypot(gapX, gapY) - 22
    })) : 0
    const labelClearance = occupiedPoints.length ? Math.min(...occupiedPoints.map((point) => Math.hypot(point.x - x, point.y - y) - halfWidth - 34)) : 1000
    const routeClearance = hasRouteDirection
      ? Math.abs((x - beforePoint.x) * normalX + (y - beforePoint.y) * normalY)
        - Math.abs(normalX) * halfWidth
        - Math.abs(normalY) * halfHeight
        - 16
      : 1000
    const markerPenalty = markerPoints.length && markerClearance < 0 ? 10_000 : 0
    const actualMarkerCollision = markerBoxes.some((box) => x + halfWidth >= box.left && x - halfWidth <= box.right && y + halfHeight >= box.top && y - halfHeight <= box.bottom)
    const labelPenalty = occupiedPoints.length && labelClearance < 0 ? 10_000 : 0
    const routePenalty = hasRouteDirection && routeClearance < 0 ? 10_000 : 0
    return Math.min(markerClearance, labelClearance, routeClearance) - overlayPenalty - markerPenalty - (actualMarkerCollision ? 10_000 : 0) - labelPenalty - routePenalty - Math.hypot(offsetX, offsetY) * 0.18
  }
  const offset = offsets.reduce((best, candidate) => score(candidate) > score(best) ? candidate : best)
  if (score(offset) <= -5_000) return null
  return map.unproject(new MapPoint(center.x + offset[0], center.y + offset[1])).toArray()
}

function routeLabelGeoJson(days: DayPlan[], map: MapLibreMap | undefined, selectedLegId: string | null, selectedActivityId: string | null, places: Place[] = [], locale: Locale = "en", visibleModes: string[] | null = null, paletteDays: DayPlan[] = days, colorBy: "day" | "mode" = "day") {
  const features: Feature<GeoJSONPoint>[] = []
  const occupiedLabels: [number, number][] = []
  const endpointLabel = (segment: DayPlan["legs"][number]["segments"][number]) => [segment.fromPlaceId, segment.toPlaceId]
    .map((placeId) => placeId ? places.find((place) => place.id === placeId) : undefined)
    .filter((place): place is Place => Boolean(place))
    .map((place) => locale === "ko" && place.localName ? place.localName : place.name)
    .join(" → ")
  const boardingLabel = (segment: DayPlan["legs"][number]["segments"][number]) => [segment.boardAt ? `board ${segment.boardAt}` : "", segment.exitAt ? `exit ${segment.exitAt}` : ""].filter(Boolean).join(" · ")
  for (const day of days) {
    const paletteIndex = Math.max(0, paletteDays.findIndex((item) => item.id === day.id))
    for (const leg of day.legs) {
      if (!selectedLegId || leg.id !== selectedLegId) continue
      const timing = connectionTiming(day, leg)
      for (const [segmentIndex, segment] of leg.segments.entries()) {
        if (visibleModes !== null && !visibleModes.includes(segment.mode)) continue
        const coordinates = mapSegmentCoordinates(segment)
        if (!coordinates) continue
        const coordinateIndex = Math.floor((coordinates.length - 1) / 2)
        const departure = segment.departure ?? (leg.segments.length === 1 ? timing.departure : null)
        const arrival = segment.arrival ?? (leg.segments.length === 1 ? timing.arrival : null)
        const durationMinutes = segment.durationMinutes ?? (leg.segments.length === 1 ? timing.durationMinutes : null)
        const duration = durationMinutes === null ? (locale === "ko" ? "소요 시간 미확인" : "duration unknown") : `${Math.round(durationMinutes)} min${segment.durationStatus === "estimate" ? (locale === "ko" ? " 추정" : " est.") : ""}`
        const timingLabel = departure && arrival ? `${departure} → ${arrival} · ${duration}` : `depart ${departure ?? "—"} · arrive ${arrival ?? "—"} · ${duration}`
        const part = leg.segments.length > 1 ? ` · ${segmentIndex + 1}/${leg.segments.length}` : ""
        const endpoints = endpointLabel(segment)
        const boarding = boardingLabel(segment)
        const labelTitle = leg.segments.length > 1 ? `${segmentIndex + 1}/${leg.segments.length} · ${segment.mode}` : leg.label
        const label = `${labelTitle}${part && leg.segments.length === 1 ? part : ""}${endpoints ? ` · ${endpoints}` : ""}\n${timingLabel}\n${routeSegmentGeometryLabel(segment, locale)}${boarding ? `\n${boarding}` : ""}`
        let anchor: [number, number] | null = coordinates[coordinateIndex]
        const visibleDayIndex = days.findIndex((item) => item.id === day.id)
        const lineOffset = (visibleDayIndex - (days.length - 1) / 2) * 2.5 + (day.legs.indexOf(leg) - (day.legs.length - 1) / 2) * 1.4
        if (map && coordinates.length > 1 && lineOffset !== 0) {
          const before = map.project(coordinates[Math.max(0, coordinateIndex - 1)])
          const after = map.project(coordinates[Math.min(coordinates.length - 1, coordinateIndex + 1)])
          const length = Math.hypot(after.x - before.x, after.y - before.y) || 1
          const offsetPoint = map.project(anchor)
          anchor = map.unproject(new MapPoint(offsetPoint.x - ((after.y - before.y) / length) * lineOffset, offsetPoint.y + ((after.x - before.x) / length) * lineOffset)).toArray()
        }
        anchor = collisionSafeLabelAnchor(map, anchor, coordinates[Math.max(0, coordinateIndex - 1)], coordinates[Math.min(coordinates.length - 1, coordinateIndex + 1)], places, label, occupiedLabels)
        if (!anchor) continue
        occupiedLabels.push(anchor)
        features.push({ type: "Feature", id: `label:${leg.id}:${segment.id}`, properties: { routeId: leg.id, label, color: colorBy === "mode" ? mapModeColor(segment.mode) : routePalette[paletteIndex % routePalette.length] }, geometry: { type: "Point", coordinates: anchor } })
      }
    }
    const activity = day.activities.find((item) => item.id === selectedActivityId)
    if (!activity) continue
    for (const [segmentIndex, segment] of (activity.segments ?? []).entries()) {
      if (visibleModes !== null && !visibleModes.includes(segment.mode)) continue
      const coordinates = mapSegmentCoordinates(segment)
      if (!coordinates) continue
      const coordinateIndex = Math.floor((coordinates.length - 1) / 2)
      const departure = segment.departure
      const arrival = segment.arrival
      const duration = segment.durationMinutes === null ? (locale === "ko" ? "소요 시간 미확인" : "duration unknown") : `${Math.round(segment.durationMinutes)} min${segment.durationStatus === "estimate" ? (locale === "ko" ? " 추정" : " est.") : ""}`
      const part = activity.segments!.length > 1 ? ` · ${segmentIndex + 1}/${activity.segments!.length}` : ""
      const timingLabel = departure || arrival
        ? `depart ${departure ?? "—"} · arrive ${arrival ?? "—"} · ${duration}`
        : activity.targetStart && activity.targetEnd
          ? `${locale === "ko" ? "활동 시간창" : "activity window"} ${activity.targetStart}–${activity.targetEnd} · ${locale === "ko" ? "이동 시각 미확인" : "travel time unknown"}`
          : `${locale === "ko" ? "이동 시각 미확인" : "travel time unknown"} · ${duration}`
      const endpoints = endpointLabel(segment)
      const boarding = boardingLabel(segment)
      const label = `${activity.title}${part}${endpoints ? ` · ${endpoints}` : ""}\n${segment.mode} · ${timingLabel}\n${routeSegmentGeometryLabel(segment, locale)}${boarding ? `\n${boarding}` : ""}`
      let anchor: [number, number] | null = coordinates[coordinateIndex]
      if (map && coordinates.length > 1) {
        const before = map.project(coordinates[Math.max(0, coordinateIndex - 1)])
        const after = map.project(coordinates[Math.min(coordinates.length - 1, coordinateIndex + 1)])
        const length = Math.hypot(after.x - before.x, after.y - before.y) || 1
        const offsetPoint = map.project(anchor)
        anchor = map.unproject(new MapPoint(offsetPoint.x - ((after.y - before.y) / length) * 2.5, offsetPoint.y + ((after.x - before.x) / length) * 2.5)).toArray()
      }
      anchor = collisionSafeLabelAnchor(map, anchor, coordinates[Math.max(0, coordinateIndex - 1)], coordinates[Math.min(coordinates.length - 1, coordinateIndex + 1)], places, label, occupiedLabels)
      if (!anchor) continue
      occupiedLabels.push(anchor)
      features.push({ type: "Feature", id: `label:activity:${activity.id}:${segment.id}`, properties: { routeId: activity.id, label, color: colorBy === "mode" ? mapModeColor(segment.mode) : routePalette[paletteIndex % routePalette.length] }, geometry: { type: "Point", coordinates: anchor } })
    }
  }
  return { type: "FeatureCollection", features } as FeatureCollection<GeoJSONPoint>
}

function syncRouteLabelMarker(
  map: MapLibreMap,
  markerRef: { current: Marker[] },
  days: DayPlan[],
  selectedLegId: string | null,
  selectedActivityId: string | null,
  places: Place[],
  locale: Locale,
  visibleModes: string[] | null = null,
  paletteDays: DayPlan[] = days,
  colorBy: "day" | "mode" = "day",
) {
  const features = routeLabelGeoJson(days, map, selectedLegId, selectedActivityId, places, locale, visibleModes, paletteDays, colorBy).features
  markerRef.current.forEach((marker) => marker.remove())
  while (markerRef.current.length > features.length) markerRef.current.pop()?.remove()
  features.forEach((feature, index) => {
    if (feature.geometry.type !== "Point" || !feature.properties) return
    const [longitude, latitude] = feature.geometry.coordinates
    const label = String(feature.properties.label ?? "")
    const color = String(feature.properties.color ?? "#202326")
    let marker = markerRef.current[index]
    let element = marker?.getElement()
    if (!marker || !element) {
      element = document.createElement("div")
      element.className = "map-route-label"
      element.dataset.testid = index === 0 ? "map-selected-route-label" : `map-selected-route-label-${index + 1}`
      element.setAttribute("role", "note")
      marker = new Marker({ element, anchor: "center" })
      markerRef.current[index] = marker
    }
    element.style.visibility = "hidden"
    element.textContent = label
    element.title = label.replaceAll("\n", " · ")
    element.setAttribute("aria-label", label.replaceAll("\n", " · "))
    element.style.setProperty("--route-label-color", color)
    marker.setLngLat([longitude, latitude])
    if (!element.isConnected) marker.addTo(map)
    requestAnimationFrame(() => {
      if (!element?.isConnected) return
      if (routeLabelFitsViewport(element, map)) element.style.visibility = ""
      else marker?.remove()
    })
  })
}

function fitMapCoordinates(
  map: MapLibreMap,
  coordinates: MapCoordinate[],
  layoutKey: string,
  maxZoom: number,
  target: "route" | "places",
  offsetAboveMobileOverlays: boolean,
) {
  map.resize()
  const bounds = coordinates.reduce((value, point) => value.extend(point), new LngLatBounds(coordinates[0], coordinates[0]))
  const southWest = bounds.getSouthWest()
  const northEast = bounds.getNorthEast()
  const frame = map.getContainer().closest<HTMLElement>(".map-frame")
  if (southWest.lng === northEast.lng && southWest.lat === northEast.lat) {
    if (frame) frame.dataset.cameraTarget = target
    map.flyTo({ center: coordinates[0], zoom: Math.min(maxZoom, 14), duration: 500 })
    return
  }

  const mobile = window.matchMedia("(max-width: 720px)").matches
  const mapRect = map.getContainer().getBoundingClientRect()
  const sheetRect = mobile ? document.getElementById("plan-pane")?.getBoundingClientRect() : undefined
  const providerNoteRect = document.querySelector(".map-provider-note")?.getBoundingClientRect()
  const inspectorRect = document.querySelector(".inspector")?.getBoundingClientRect()
  const scrubberRect = mobile && layoutKey === "map" ? document.querySelector(".time-scrubber")?.getBoundingClientRect() : undefined
  const routeTrayRect = document.querySelector(".map-route-tray")?.getBoundingClientRect()
  const overlapsMap = (rect: DOMRect | undefined) => Boolean(rect && rect.width > 0 && rect.height > 0
    && rect.right > mapRect.left && rect.left < mapRect.right
    && rect.bottom > mapRect.top && rect.top < mapRect.bottom)
  const inspectorOverlapsMap = overlapsMap(inspectorRect)
  const visibleOverlays = (mobile && inspectorOverlapsMap && inspectorRect
    ? [inspectorRect]
    : [sheetRect, scrubberRect, routeTrayRect, inspectorRect]
  ).filter((rect): rect is DOMRect => overlapsMap(rect))
  const visibleBottom = Math.min(mapRect.bottom, ...visibleOverlays.map((rect) => rect.top))
  const visibleHeight = Math.max(0, Math.min(mapRect.height, visibleBottom - mapRect.top))
  const inspectorRightInset = inspectorOverlapsMap && inspectorRect
    ? mapRect.right - Math.max(mapRect.left, inspectorRect.left) + 24
    : 100
  const topPadding = providerNoteRect && providerNoteRect.height > 0
    ? Math.max(mobile ? 24 : 100, providerNoteRect.bottom - mapRect.top + (mobile ? 18 : 40))
    : mobile ? 24 : 100
  const padding = mobile
    ? { top: topPadding, right: 24, bottom: mapRect.height - visibleHeight + 18, left: 24 }
    : { top: topPadding, right: inspectorRightInset, bottom: mapRect.height - visibleHeight + 18, left: 100 }
  if (frame) {
    frame.dataset.cameraTarget = target
    frame.dataset.cameraPadding = JSON.stringify(padding)
  }
  const options = { padding, maxZoom, ...(mobile && offsetAboveMobileOverlays ? { offset: [0, -27] as [number, number] } : {}) }
  map.fitBounds(bounds, { ...options, duration: 500 })
}

function makeArrowImage() {
  const canvas = document.createElement("canvas")
  canvas.width = 24
  canvas.height = 24
  const context = canvas.getContext("2d")
  if (!context) throw new Error("Canvas is unavailable.")
  context.fillStyle = "#202326"
  context.strokeStyle = "#ffffff"
  context.lineWidth = 1.8
  context.beginPath()
  context.moveTo(12, 2)
  context.lineTo(22, 21)
  context.lineTo(12, 16)
  context.lineTo(2, 21)
  context.closePath()
  context.fill()
  context.stroke()
  return context.getImageData(0, 0, 24, 24)
}

function initialCenter(day: DayPlan, places: Place[], offlineMapPack: OfflineMapPack | null, contextDays: DayPlan[] = [day]): [number, number] {
  if (offlineMapPack) return offlineMapPack.center
  const dayPlaceIds = new Set(day.activities.flatMap((activity) => activity.placeId ? [activity.placeId] : []))
  const points = places.filter((place) => dayPlaceIds.has(place.id) && place.coordinate).map((place) => place.coordinate!)
  // On days without sourced points, keep the map in the trip's known region instead of
  // dropping a family into the Gulf of Guinea. The empty-state still makes today's
  // missing geometry explicit; this only provides geographic context.
  if (!points.length) {
    const firstTripCoordinate = places.find((place) => place.coordinate)?.coordinate
    const firstTripRoutePoint = contextDays.flatMap((contextDay) => [
      ...contextDay.legs.flatMap((leg) => leg.segments),
      ...contextDay.activities.flatMap((activity) => activity.segments ?? []),
    ]).map(mapSegmentCoordinates).find((coordinates) => coordinates?.length)?.[0]
    return firstTripCoordinate ?? firstTripRoutePoint ?? [0, 0]
  }
  return [
    points.reduce((sum, point) => sum + point[0], 0) / points.length,
    points.reduce((sum, point) => sum + point[1], 0) / points.length,
  ]
}

function collisionOffsets(map: MapLibreMap, places: Place[], clearance = 56): [number, number][] {
  const positions = places.map((place) => map.project(place.coordinate!))
  const visited = new Set<number>()
  const offsets = places.map((): [number, number] => [0, 0])
  for (let index = 0; index < places.length; index += 1) {
    if (visited.has(index)) continue
    const group = [index]
    visited.add(index)
    for (let cursor = 0; cursor < group.length; cursor += 1) {
      const member = group[cursor]
      for (let candidate = 0; candidate < places.length; candidate += 1) {
        if (visited.has(candidate)) continue
        if (positions[member].dist(positions[candidate]) < clearance) {
          visited.add(candidate)
          group.push(candidate)
        }
      }
    }
    if (group.length < 2) continue
    const center = group.reduce((sum, member) => ({ x: sum.x + positions[member].x / group.length, y: sum.y + positions[member].y / group.length }), { x: 0, y: 0 })
    const radius = Math.max(clearance / 2, clearance / (2 * Math.sin(Math.PI / group.length)))
    group.forEach((member, ringIndex) => {
      const angle = -Math.PI / 2 + (2 * Math.PI * ringIndex) / group.length
      const destinationX = center.x + Math.cos(angle) * radius
      const destinationY = center.y + Math.sin(angle) * radius
      offsets[member] = [Math.round(destinationX - positions[member].x), Math.round(destinationY - positions[member].y)]
    })
  }

  // Keep tappable map targets clear of the controls that float above the map.
  // This matters after focusing a single place, when the map may no longer use
  // the wider padding from fitBounds and a pin can land under the provider pill.
  const mapBounds = map.getContainer().getBoundingClientRect()
  const targetSize = 44
  const targetHalf = 22
  const targetSeparation = targetSize + 8
  const targetGap = 24
  const obstacles = Array.from(document.querySelectorAll<HTMLElement>(
    ".map-top-controls > *, .map-provider-note, .map-status, .map-route-tray, .time-scrubber, .map-focus-button, .maplibregl-ctrl",
  )).flatMap((element) => {
    const style = window.getComputedStyle(element)
    const bounds = element.getBoundingClientRect()
    if (style.display === "none" || style.visibility === "hidden" || !bounds.width || !bounds.height) return []
    const left = Math.max(bounds.left, mapBounds.left) - mapBounds.left
    const top = Math.max(bounds.top, mapBounds.top) - mapBounds.top
    const right = Math.min(bounds.right, mapBounds.right) - mapBounds.left
    const bottom = Math.min(bounds.bottom, mapBounds.bottom) - mapBounds.top
    return right > left && bottom > top ? [{ left, top, right, bottom }] : []
  })
  const centers = positions.map((position, index) => ({ x: position.x + offsets[index][0], y: position.y + offsets[index][1] }))
  const clearsControls = (x: number, y: number) => obstacles.every((obstacle) =>
    x + targetHalf + targetGap <= obstacle.left ||
    x - targetHalf - targetGap >= obstacle.right ||
    y + targetHalf + targetGap <= obstacle.top ||
    y - targetHalf - targetGap >= obstacle.bottom,
  )
  const clearsTargets = (x: number, y: number, index: number) => centers.every((other, otherIndex) =>
    otherIndex === index || Math.abs(other.x - x) >= targetSeparation || Math.abs(other.y - y) >= targetSeparation,
  )
  const inMapBounds = (x: number, y: number) =>
    x >= targetHalf + 4 && x <= mapBounds.width - targetHalf - 4 &&
    y >= targetHalf + 4 && y <= mapBounds.height - targetHalf - 4
  centers.forEach((center, index) => {
    if (inMapBounds(center.x, center.y) && clearsControls(center.x, center.y) && clearsTargets(center.x, center.y, index)) return
    let replacement: { x: number; y: number } | undefined
    for (let radius = 48; radius <= 384 && !replacement; radius += 16) {
      for (let step = 0; step < 32; step += 1) {
        const angle = (Math.PI * 2 * step) / 32
        const x = center.x + Math.cos(angle) * radius
        const y = center.y + Math.sin(angle) * radius
        if (!inMapBounds(x, y)) continue
        if (!clearsControls(x, y)) continue
        if (!clearsTargets(x, y, index)) continue
        replacement = { x, y }
        break
      }
    }
    if (!replacement) {
      let bestScore = Number.POSITIVE_INFINITY
      for (let y = targetHalf + 4; y <= mapBounds.height - targetHalf - 4; y += 24) {
        for (let x = targetHalf + 4; x <= mapBounds.width - targetHalf - 4; x += 24) {
          const controlPenalty = clearsControls(x, y) ? 0 : 1_000_000
          const overlapPenalty = centers.reduce((count, other, otherIndex) => count + Number(
            otherIndex !== index && Math.abs(other.x - x) < targetSeparation && Math.abs(other.y - y) < targetSeparation,
          ), 0) * 10_000
          const distancePenalty = (x - center.x) ** 2 + (y - center.y) ** 2
          const score = controlPenalty + overlapPenalty + distancePenalty
          if (score < bestScore) {
            bestScore = score
            replacement = { x, y }
          }
        }
      }
    }
    if (!replacement) return
    centers[index] = replacement
    offsets[index] = [Math.round(replacement.x - positions[index].x), Math.round(replacement.y - positions[index].y)]
  })
  return offsets
}

export function MapCanvas({ day, playbackDay, contextDays, allDays, comparisonDays, layoutKey, places, selectedActivityId, selectedLegId, selectedSegmentId, playbackTime, dark, locale, offlineMapPack, onlineBasemap, coordinatePicking, previewCoordinate, onOfflinePackError, onSelectActivity, onSelectLeg, onSelectSegment, onSelectDay, onPickCoordinate, onMapCenterChange, onOpenOfflineMaps, onVisibleDaysChange }: Props) {
  const container = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MapLibreMap | null>(null)
  const lastViewRef = useRef<{ center: [number, number]; zoom: number } | null>(null)
  const markerRefs = useRef<Marker[]>([])
  const placeMarkerLayoutRef = useRef<() => void>(() => {})
  const routeLabelMarkerRef = useRef<Marker[]>([])
  const journeyEndpointMarkerRefs = useRef<Marker[]>([])
  const transferEventMarkerRefs = useRef<Marker[]>([])
  const previewMarkerRef = useRef<Marker | null>(null)
  const playbackMarkerRef = useRef<Marker | null>(null)
  const playbackElementRef = useRef<HTMLDivElement | null>(null)
  const mapLoadReadyRef = useRef(false)
  const mapContextCenteredRef = useRef(false)
  const mapContextKeyRef = useRef("")
  const selectedLegIdRef = useRef(selectedLegId)
  const selectedActivityIdRef = useRef(selectedActivityId)
  const onSelectSegmentRef = useRef(onSelectSegment)
  const localeRef = useRef(locale)
  const coordinatePickingRef = useRef(coordinatePicking)
  const routeColorByRef = useRef<"day" | "mode">("day")
  const [status, setStatus] = useState<"loading" | "ready" | "offline" | "error">("loading")
  const [mapIdle, setMapIdle] = useState(false)
  const [retryVersion, setRetryVersion] = useState(0)
  const [mapViewport, setMapViewport] = useState<{ center: string; zoom: string }>({ center: "", zoom: "" })
  const [mapDimensions, setMapDimensions] = useState("")
  const [dayFilterState, setDayFilterState] = useState<{ sourceKey: string; ids: string[] | null }>({ sourceKey: "", ids: null })
  const [visibleModes, setVisibleModes] = useState<string[] | null>(null)
  const visibleModesRef = useRef(visibleModes)
  const [routeColorBy, setRouteColorBy] = useState<"day" | "mode">("day")
  const [showAllRoutes, setShowAllRoutes] = useState(false)
  const [routeDetailsExpanded, setRouteDetailsExpanded] = useState(false)
  const routeTrayRef = useRef<HTMLDivElement>(null)
  const sourceDays = useMemo(() => allDays?.length ? allDays : [day], [allDays, day])
  const paletteDays = useMemo(() => allDays?.length ? allDays : contextDays?.length ? contextDays : [day], [allDays, contextDays, day])
  const contextKey = (contextDays ?? [day]).map((item) => item.id).join("|")
  const sourceDayKey = sourceDays.map((item) => item.id).join("|")
  const visibleMapDayIds = dayFilterState.sourceKey === sourceDayKey ? dayFilterState.ids : null
  const setVisibleMapDayIds = (next: string[] | null | ((current: string[] | null) => string[] | null)) => setDayFilterState((current) => {
    const currentIds = current.sourceKey === sourceDayKey ? current.ids : null
    return { sourceKey: sourceDayKey, ids: typeof next === "function" ? next(currentIds) : next }
  })
  const shownDays = useMemo(() => sourceDays.filter((item) => visibleMapDayIds === null || visibleMapDayIds.includes(item.id)), [sourceDays, visibleMapDayIds])
  useEffect(() => { onVisibleDaysChange?.(sourceDayKey, shownDays.map((item) => item.id)) }, [onVisibleDaysChange, sourceDayKey, shownDays])
  const comparisonVisibleDays = useMemo(() => comparisonDays?.filter((baseDay) => sourceDays.some((item) => item.id === baseDay.id) && (visibleMapDayIds === null || visibleMapDayIds.includes(baseDay.id))) ?? [], [comparisonDays, sourceDays, visibleMapDayIds])
  const visibleModeNames = useMemo(() => {
    const segments = [...sourceDays, ...comparisonVisibleDays].flatMap((item) => [
      ...item.legs.flatMap((leg) => leg.segments),
      ...item.activities.filter((activity) => activity.status !== "skipped").flatMap((activity) => activity.segments ?? []),
    ])
    return [...new Set(segments.map((segment) => segment.mode))].sort()
  }, [sourceDays, comparisonVisibleDays])
  const shownDaysRef = useRef(shownDays)
  const paletteDaysRef = useRef(paletteDays)
  const activePlaces = useMemo(() => {
    const mappedDays = [...shownDays, ...comparisonVisibleDays]
    const ids = new Set(mappedDays.flatMap((shownDay) => [
      ...shownDay.activities.flatMap((activity) => activity.status !== "skipped" ? [activity.placeId, activity.transport?.fromPlaceId, activity.transport?.toPlaceId, ...(activity.segments ?? []).flatMap((segment) => [segment.fromPlaceId, segment.toPlaceId])].filter((placeId): placeId is string => Boolean(placeId)) : []),
      ...shownDay.legs.flatMap((leg) => leg.segments.flatMap((segment) => [segment.fromPlaceId, segment.toPlaceId].filter((placeId): placeId is string => Boolean(placeId)))),
    ]))
    return places.filter((place) => ids.has(place.id) && place.coordinate)
  }, [places, shownDays, comparisonVisibleDays])
  const stopOrderByPlaceId = useMemo(() => mapStopOrderByPlaceId(shownDays), [shownDays])
  const activePlacesRef = useRef(activePlaces)
  const layoutKeyRef = useRef(layoutKey)
  const selectedActivity = shownDays.flatMap((shownDay) => shownDay.activities).find((activity) => activity.id === selectedActivityId) ?? null
  const selectedPlace = selectedActivity?.placeId ? activePlaces.find((place) => place.id === selectedActivity.placeId) ?? null : null
  const selectedCoordinateEvidence = selectedPlace?.evidence.find((item) => item.field === "coordinate")
  const selectedCoordinateIsStale = selectedCoordinateEvidence?.status === "stale" || Boolean(selectedCoordinateEvidence?.validUntil && day.date > selectedCoordinateEvidence.validUntil.slice(0, 10))
  const selectedCoordinateIsVerified = selectedCoordinateEvidence?.status === "verified" && !selectedCoordinateIsStale
  const offlineDisplayZoomCap = offlineMapPack?.maxZoom ?? 19
  const selectedPlaceZoom = selectedPlace?.coordinate ? Math.min(selectedCoordinateIsVerified ? selectedPlace.coordinateKind === "venue_entrance" ? 17 : 15.5 : 13.5, offlineDisplayZoomCap) : null
  const selectedRoute = useMemo(() => selectedRouteCoordinates(
    shownDays,
    selectedLegId,
    selectedActivityId,
    selectedSegmentId,
    visibleModes === null ? null : new Set(visibleModes),
  ), [shownDays, selectedLegId, selectedActivityId, selectedSegmentId, visibleModes])
  const baselineGeojson = useMemo(() => comparisonVisibleDays.length ? buildMapRouteFeatures(comparisonVisibleDays, null, null, comparisonDays, "baseline") : null, [comparisonDays, comparisonVisibleDays])
  const visibleBaselineGeometryCount = baselineGeojson?.features.filter((feature) => visibleModes === null || (typeof feature.properties?.mode === "string" && visibleModes.includes(feature.properties.mode))).length ?? 0
  const geojson = useMemo(() => {
    const active = buildMapRouteFeatures(shownDays, selectedLegId, selectedActivityId, paletteDays, "active", routeColorBy, selectedSegmentId)
    return baselineGeojson ? { ...active, features: [...baselineGeojson.features, ...active.features] } : active
  }, [shownDays, selectedLegId, selectedActivityId, selectedSegmentId, paletteDays, baselineGeojson, routeColorBy])
  const transitStopGeojson = useMemo(() => {
    const active = buildMapTransitStopFeatures(shownDays, selectedLegId, selectedActivityId, paletteDays, "active", routeColorBy, locale, selectedSegmentId)
    const baseline = comparisonVisibleDays.length ? buildMapTransitStopFeatures(comparisonVisibleDays, null, null, comparisonDays, "baseline", routeColorBy, locale) : null
    return baseline ? { ...active, features: [...baseline.features, ...active.features] } : active
  }, [shownDays, selectedLegId, selectedActivityId, selectedSegmentId, paletteDays, comparisonVisibleDays, comparisonDays, routeColorBy, locale])
  const geojsonRef = useRef(geojson)
  const transitStopGeojsonRef = useRef(transitStopGeojson)
  const routeEntries = useMemo(() => shownDays.flatMap((shownDay) => {
    const visibleSegments = (segments: DayPlan["legs"][number]["segments"]) => visibleModes === null ? segments : segments.filter((segment) => visibleModes.includes(segment.mode))
    const legs = shownDay.legs.flatMap((leg) => {
      const segments = visibleSegments(leg.segments)
      if (visibleModes !== null && segments.length === 0 && !visibleModes.includes(leg.mode)) return []
      return [{ day: shownDay, id: leg.id, title: leg.label, segments, segmentCount: segments.length, modes: [...new Set(segments.map((segment) => segment.mode).concat(segments.length === 0 ? [leg.mode] : []))], summary: segments.map((segment) => routeSegmentSummary(segment, locale)).join(" · ") || (locale === "ko" ? "경로 정보 미확인" : "Route details unknown"), time: segments.find((segment) => segment.departure)?.departure ?? connectionTiming(shownDay, leg).departure, kind: "leg" as const }]
    })
    const activities = shownDay.activities.flatMap((activity) => {
      if (activity.status === "skipped") return []
      const segments = visibleSegments(activity.segments ?? [])
      const fallbackMode = activity.transport?.mode ?? segments.find((segment) => segment.kind !== "wait" && segment.kind !== "buffer")?.mode
      if (!activity.transport && !fallbackMode) return []
      if (visibleModes !== null && segments.length === 0 && (!fallbackMode || !visibleModes.includes(fallbackMode))) return []
      return [{ day: shownDay, id: activity.id, title: activity.title, segments, segmentCount: segments.length, modes: [...new Set(segments.map((segment) => segment.mode).concat(segments.length === 0 && fallbackMode ? [fallbackMode] : []))], summary: segments.map((segment) => routeSegmentSummary(segment, locale)).join(" · ") || (locale === "ko" ? "경로 정보 미확인" : "Route details unknown"), time: activity.targetStart, kind: "activity" as const }]
    })
    return [...legs, ...activities]
  }).sort((left, right) => sourceDays.indexOf(left.day) - sourceDays.indexOf(right.day) || (left.time ?? "99:99").localeCompare(right.time ?? "99:99")), [shownDays, locale, sourceDays, visibleModes])
  useEffect(() => {
    if (routeTrayRef.current) routeTrayRef.current.scrollTop = 0
  }, [sourceDayKey, visibleMapDayIds, visibleModes])
  const routeCount = routeEntries.length
  const routeCoverage = routeGeometryCoverage(shownDays, visibleModes === null ? null : new Set(visibleModes))
  const routeGeometrySummary = locale === "ko"
    ? `경로 구간 ${routeCoverage.mapped}/${routeCoverage.total} · 확인 ${routeCoverage.verified} · 참고 ${routeCoverage.reference} · 도식 ${routeCoverage.schematic} · 미확인 ${routeCoverage.unknown}`
    : `${routeCoverage.mapped}/${routeCoverage.total} path segments · ${routeCoverage.verified} verified · ${routeCoverage.reference} reference · ${routeCoverage.schematic} schematic · ${routeCoverage.unknown} unknown`
  const compactRouteGeometrySummary = locale === "ko"
    ? `${routeCoverage.mapped}/${routeCoverage.total} 경로`
    : `${routeCoverage.mapped}/${routeCoverage.total} paths mapped`
  const hasPlanEntries = shownDays.some((shownDay) => shownDay.activities.length > 0 || shownDay.legs.length > 0)
  const hasSourcedMapFeatures = activePlaces.length > 0 || geojson.features.length > 0 || transitStopGeojson.features.length > 0
  const missingBasemap = !offlineMapPack && !onlineBasemap
  const showOfflineMapAction = missingBasemap && status !== "loading"
  const showMapRetryAction = onlineBasemap && (status === "offline" || status === "error")
  const mapStatus = status === "loading" ? (locale === "ko" ? "지도를 불러오는 중" : "Loading map")
    : status === "offline" ? label(locale, "mapOffline")
      : status === "error" ? (locale === "ko" ? "지도를 사용할 수 없습니다 · 일정은 계속 이용 가능" : "Map unavailable · itinerary remains available")
        : offlineMapPack ? (locale === "ko" ? "오프라인 지역 지도 · 경로 참조" : "Offline regional map · route references")
          : onlineBasemap ? "OpenFreeMap · route references"
            : label(locale, "mapNoBasemap")
  const compactMapStatus = status === "loading" ? (locale === "ko" ? "지도 불러오는 중" : "Loading map")
    : status === "offline" ? (locale === "ko" ? "오프라인" : "Offline")
      : status === "error" ? (locale === "ko" ? "지도 사용 불가" : "Map unavailable")
        : offlineMapPack ? (locale === "ko" ? "오프라인 지도" : "Offline map")
          : onlineBasemap ? "OpenFreeMap"
            : (locale === "ko" ? "배경 지도 없음" : "No basemap")

  useEffect(() => { shownDaysRef.current = shownDays }, [shownDays])
  useEffect(() => { paletteDaysRef.current = paletteDays }, [paletteDays])
  useEffect(() => { selectedLegIdRef.current = selectedLegId }, [selectedLegId])
  useEffect(() => { selectedActivityIdRef.current = selectedActivityId }, [selectedActivityId])
  useEffect(() => { onSelectSegmentRef.current = onSelectSegment }, [onSelectSegment])
  useEffect(() => { localeRef.current = locale }, [locale])
  useEffect(() => { coordinatePickingRef.current = coordinatePicking }, [coordinatePicking])
  useEffect(() => { visibleModesRef.current = visibleModes }, [visibleModes])
  useEffect(() => { routeColorByRef.current = routeColorBy }, [routeColorBy])
  useEffect(() => { activePlacesRef.current = activePlaces }, [activePlaces])
  useEffect(() => { geojsonRef.current = geojson }, [geojson])
  useEffect(() => { transitStopGeojsonRef.current = transitStopGeojson }, [transitStopGeojson])

  useEffect(() => {
    const frame = container.current?.closest<HTMLElement>(".map-frame")
    const sheet = document.getElementById("plan-pane")
    if (!frame || !sheet) return
    const overlayRegion = frame.closest<HTMLElement>(".map-region") ?? frame
    const updateSheetClearance = () => {
      if (!window.matchMedia("(max-width: 720px)").matches) {
        overlayRegion.style.removeProperty("--map-sheet-clearance")
        return
      }
      const frameBounds = frame.getBoundingClientRect()
      const sheetBounds = sheet.getBoundingClientRect()
      overlayRegion.style.setProperty("--map-sheet-clearance", `${Math.max(0, frameBounds.bottom - sheetBounds.top)}px`)
    }
    const observer = new ResizeObserver(updateSheetClearance)
    observer.observe(frame)
    observer.observe(overlayRegion)
    observer.observe(sheet)
    window.addEventListener("resize", updateSheetClearance, { passive: true })
    updateSheetClearance()
    const frameRequest = window.requestAnimationFrame(updateSheetClearance)
    return () => {
      window.cancelAnimationFrame(frameRequest)
      window.removeEventListener("resize", updateSheetClearance)
      observer.disconnect()
      overlayRegion.style.removeProperty("--map-sheet-clearance")
    }
  }, [layoutKey])

  useEffect(() => {
    const mapContainer = container.current
    if (!mapContainer || mapRef.current) return
    setStatus("loading")
    let packErrorReported = false
    if (offlineMapPack) installProtocol(offlineMapPack, (message) => {
      if (packErrorReported) return
      packErrorReported = true
      onOfflinePackError(offlineMapPack, message)
    })
    const usesOnlineBasemap = !offlineMapPack && onlineBasemap
    const baseSource: StyleSpecification["sources"][string] | null = offlineMapPack
      ? { type: offlineMapPack.tileType, url: `pmtiles://${offlineMapPack.fileName}`, bounds: offlineMapPack.bounds, attribution: offlineMapPack.attribution, minzoom: offlineMapPack.minZoom, maxzoom: offlineMapPack.maxZoom }
      : null
    const baseLayers: NonNullable<StyleSpecification["layers"]> = offlineMapPack?.tileType === "vector"
      ? [
          { id: "offline-earth", type: "fill", source: "base", "source-layer": "earth", paint: { "fill-color": dark ? "#2a2c2e" : "#e8e7e1" } },
          { id: "offline-landcover", type: "fill", source: "base", "source-layer": "landcover", paint: { "fill-color": dark ? "#282b29" : "#e3e3dc", "fill-opacity": 0.72 } },
          { id: "offline-landuse", type: "fill", source: "base", "source-layer": "landuse", paint: { "fill-color": dark ? "#292b2c" : "#ebeae5", "fill-opacity": 0.7 } },
          { id: "offline-water", type: "fill", source: "base", "source-layer": "water", paint: { "fill-color": dark ? "#303539" : "#dfe4e5" } },
          { id: "offline-buildings", type: "fill", source: "base", "source-layer": "buildings", paint: { "fill-color": dark ? "#383a3b" : "#deddd6", "fill-opacity": 0.8 } },
          { id: "offline-roads", type: "line", source: "base", "source-layer": "roads", paint: { "line-color": dark ? "#666a6b" : "#ffffff", "line-width": ["interpolate", ["linear"], ["zoom"], 7, 0.5, 14, 2.2] } },
          { id: "offline-boundaries", type: "line", source: "base", "source-layer": "boundaries", paint: { "line-color": dark ? "#595d5f" : "#c2c0b8", "line-width": 0.7, "line-dasharray": [2, 1] } },
          { id: "offline-road-labels", type: "symbol", source: "base", "source-layer": "roads", minzoom: 11, layout: { "symbol-placement": "line", "text-field": ["coalesce", ["get", "name"], ["get", "name:en"], ["get", "name:ja"], ["get", "name:ko"]], "text-font": ["Noto Sans Regular"], "text-size": 10, "text-max-angle": 35, "text-padding": 5, "text-optional": true }, paint: { "text-color": dark ? "#d5d5d1" : "#56585a", "text-halo-color": dark ? "#222426" : "#f8f7f2", "text-halo-width": 1.5 } },
          { id: "offline-place-labels", type: "symbol", source: "base", "source-layer": "places", minzoom: 6, maxzoom: 12, layout: { "text-field": ["coalesce", ["get", "name"], ["get", "name:en"], ["get", "name:ja"], ["get", "name:ko"]], "text-font": ["Noto Sans Regular"], "text-size": ["interpolate", ["linear"], ["zoom"], 6, 9, 11, 10], "text-padding": 8, "text-optional": true }, paint: { "text-color": dark ? "#e2e2de" : "#3b3d3f", "text-halo-color": dark ? "#1c1e20" : "#f6f5f0", "text-halo-width": 1.7 } },
          { id: "offline-water-labels", type: "symbol", source: "base", "source-layer": "water", minzoom: 8, layout: { "text-field": ["coalesce", ["get", "name"], ["get", "name:en"], ["get", "name:ja"], ["get", "name:ko"]], "text-font": ["Noto Sans Regular"], "text-size": 10, "text-padding": 5, "text-optional": true }, paint: { "text-color": dark ? "#aeb9bf" : "#667880", "text-halo-color": dark ? "#25292b" : "#e5e9e8", "text-halo-width": 1.4 } },
        ]
      : offlineMapPack?.tileType === "raster" ? [{ id: "base-raster", type: "raster", source: "base", paint: { "raster-opacity": dark ? 0.82 : 1, "raster-saturation": dark ? -0.75 : -0.05, "raster-brightness-min": 0, "raster-brightness-max": dark ? 0.55 : 1 } }] : []
    const inlineStyle: StyleSpecification = {
      version: 8,
      glyphs: `${import.meta.env.BASE_URL}glyphs/{fontstack}/{range}.pbf`,
      sources: {
        ...(baseSource ? { base: baseSource } : {}),
        routes: { type: "geojson", data: geojson },
        "transit-stops": { type: "geojson", data: transitStopGeojson },
      },
      layers: [
        { id: "background", type: "background", paint: { "background-color": dark ? "#17191b" : "#e9e8e3" } },
        ...baseLayers,
        ...routeLayers(dark),
        ...transitStopLayers(dark),
      ],
    }
    const lastView = lastViewRef.current
    const hasTripMapContext = places.some((place) => place.coordinate) || transitStopGeojson.features.length > 0 || (contextDays ?? [day]).some((contextDay) => [
      ...contextDay.legs.flatMap((leg) => leg.segments),
      ...contextDay.activities.flatMap((activity) => activity.segments ?? []),
    ].some((segment) => Boolean(mapSegmentCoordinates(segment)?.length)))
    const map = new MapLibreMap({
      container: mapContainer,
      center: lastView?.center ?? initialCenter(day, places, offlineMapPack, contextDays),
      zoom: lastView?.zoom ?? (offlineMapPack ? Math.max(offlineMapPack.minZoom, Math.min(offlineMapPack.maxZoom, activePlaces.length > 2 ? 12 : 13)) : activePlaces.length > 0 ? activePlaces.length > 2 ? 12 : 13 : hasTripMapContext ? 10 : 1.5),
      maxZoom: offlineDisplayZoomCap,
      attributionControl: false,
      style: usesOnlineBasemap ? (dark ? DARK_ONLINE_MAP_STYLE : ONLINE_MAP_STYLE) : inlineStyle,
    })
    mapRef.current = map
    mapLoadReadyRef.current = Boolean(map.isStyleLoaded())
    let resizeFrame = 0
    const resizeMap = () => {
      cancelAnimationFrame(resizeFrame)
      resizeFrame = requestAnimationFrame(() => {
        if (mapContainer.isConnected && mapContainer.clientWidth > 0 && mapContainer.clientHeight > 0) {
          map.resize()
          setMapDimensions(`${mapContainer.clientWidth}x${mapContainer.clientHeight}`)
        }
      })
    }
    const resizeObserver = new ResizeObserver(resizeMap)
    resizeObserver.observe(mapContainer)
    window.addEventListener("resize", resizeMap, { passive: true })
    map.addControl(new NavigationControl({ showCompass: false }), "top-right")
    map.addControl(new AttributionControl({ compact: true }), "bottom-right")
    const updateRouteLabel = () => {
      syncRouteLabelMarker(map, routeLabelMarkerRef, shownDaysRef.current, selectedLegIdRef.current, selectedActivityIdRef.current, activePlacesRef.current, localeRef.current, visibleModesRef.current, paletteDaysRef.current, routeColorByRef.current)
    }
    const updateOfflineBaseFeatureCount = () => {
      if (!offlineMapPack || offlineMapPack.tileType !== "vector") return
      const frame = mapContainer.closest<HTMLElement>(".map-frame")
      if (!frame) return
      const layerIds = baseLayers.map((layer) => layer.id).filter((id) => map.getLayer(id))
      frame.dataset.offlineBaseFeatureCount = String(map.queryRenderedFeatures({ layers: layerIds }).length)
    }
    let offlineBaseFeatureSnapshotRecorded = false
    const updateViewport = () => {
      const center = map.getCenter()
      lastViewRef.current = { center: [center.lng, center.lat], zoom: map.getZoom() }
      setMapViewport({ center: `${center.lng.toFixed(5)},${center.lat.toFixed(5)}`, zoom: map.getZoom().toFixed(2) })
      onMapCenterChange([center.lng, center.lat])
    }
    map.on("load", () => {
      mapLoadReadyRef.current = true
      if (usesOnlineBasemap) addOnlineRouteOverlay(map, geojsonRef.current, transitStopGeojsonRef.current, dark)
      else if (!map.hasImage("fieldtrip-arrow")) map.addImage("fieldtrip-arrow", makeArrowImage(), { pixelRatio: 2 })
      const routes = map.getSource("routes") as GeoJSONSource | undefined
      routes?.setData(geojsonRef.current)
      const transitStops = map.getSource("transit-stops") as GeoJSONSource | undefined
      transitStops?.setData(transitStopGeojsonRef.current)
      setStatus("ready")
      updateRouteLabel()
      updateViewport()
      const handleRouteClick = (event: MapLayerMouseEvent) => {
        if (coordinatePickingRef.current) return
        const properties = event.features?.[0]?.properties
        if (properties?.scenarioRole === "active" && typeof properties.segmentId === "string" && typeof properties.dayId === "string") {
          onSelectSegmentRef.current(properties.segmentId, properties.dayId)
          return
        }
        if (typeof properties?.legId === "string") onSelectLeg(properties.legId, typeof properties.dayId === "string" ? properties.dayId : undefined)
        else if (typeof properties?.activityId === "string") onSelectActivity(properties.activityId, typeof properties.dayId === "string" ? properties.dayId : undefined)
      }
      map.on("click", "route-lines-verified", handleRouteClick)
      map.on("click", "route-lines-reference", handleRouteClick)
      map.on("click", "route-lines-schematic", handleRouteClick)
      map.on("click", "transit-stop-points", handleRouteClick)
      map.on("click", "transit-stop-sequence", handleRouteClick)
      map.on("click", "transit-stop-source-points", handleRouteClick)
      map.on("click", "transit-stop-source-sequence", handleRouteClick)
      map.on("mouseenter", "transit-stop-points", () => { map.getCanvas().style.cursor = "pointer" })
      map.on("mouseleave", "transit-stop-points", () => { map.getCanvas().style.cursor = "" })
      map.on("mouseenter", "transit-stop-source-points", () => { map.getCanvas().style.cursor = "pointer" })
      map.on("mouseleave", "transit-stop-source-points", () => { map.getCanvas().style.cursor = "" })
    })
    map.on("movestart", () => setMapIdle(false))
    map.on("idle", () => {
      if (!offlineBaseFeatureSnapshotRecorded && offlineMapPack?.tileType === "vector") {
        updateOfflineBaseFeatureCount()
        offlineBaseFeatureSnapshotRecorded = true
      }
      setMapIdle(true)
    })
    map.on("moveend", () => { updateRouteLabel(); updateViewport(); placeMarkerLayoutRef.current() })
    map.on("resize", updateRouteLabel)
    const routeLabelOverlayObserver = new ResizeObserver(() => {
      requestAnimationFrame(updateRouteLabel)
      requestAnimationFrame(() => placeMarkerLayoutRef.current())
    })
    for (const element of document.querySelectorAll<HTMLElement>(".map-provider-note, .map-route-tray, .time-scrubber, .map-status, .map-top-controls, .map-focus-button, .maplibregl-ctrl, #plan-pane, .inspector")) routeLabelOverlayObserver.observe(element)
    const routeLabelAfterTransition = (event: Event) => {
      if (event.target instanceof Element && event.target.matches(".map-provider-note, .map-route-tray, .time-scrubber, .map-status, .map-top-controls, .map-focus-button, #plan-pane, .inspector, .map-region")) {
        requestAnimationFrame(updateRouteLabel)
        requestAnimationFrame(() => placeMarkerLayoutRef.current())
      }
    }
    document.addEventListener("transitionend", routeLabelAfterTransition, true)
    let routeLabelLayoutTimer = 0
    const routeLabelLayoutObserver = new MutationObserver(() => {
      window.clearTimeout(routeLabelLayoutTimer)
      routeLabelLayoutTimer = window.setTimeout(() => {
        requestAnimationFrame(updateRouteLabel)
        requestAnimationFrame(() => placeMarkerLayoutRef.current())
      }, 420)
    })
    for (const element of document.querySelectorAll<HTMLElement>(".app-shell, #plan-pane, .map-region")) routeLabelLayoutObserver.observe(element, { attributes: true, attributeFilter: ["class", "style", "data-sheet"] })
    map.on("error", (event) => {
      if (usesOnlineBasemap || event.error?.message?.toLowerCase().includes("tile") || event.error?.message?.toLowerCase().includes("fetch")) setStatus("offline")
      else setStatus((current) => current === "ready" ? current : "error")
    })

    return () => {
      cancelAnimationFrame(resizeFrame)
      window.removeEventListener("resize", resizeMap)
      document.removeEventListener("transitionend", routeLabelAfterTransition, true)
      routeLabelOverlayObserver.disconnect()
      routeLabelLayoutObserver.disconnect()
      window.clearTimeout(routeLabelLayoutTimer)
      resizeObserver.disconnect()
      markerRefs.current.forEach((marker) => marker.remove())
      markerRefs.current = []
      routeLabelMarkerRef.current.forEach((marker) => marker.remove())
      routeLabelMarkerRef.current = []
      map.remove()
      mapRef.current = null
      mapLoadReadyRef.current = false
    }
    // Map creation owns a stable instance. Data and callbacks update in separate effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dark, offlineMapPack?.fileName, onlineBasemap, retryVersion])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const handleMapClick = (event: MapMouseEvent) => {
      if (coordinatePicking) onPickCoordinate([event.lngLat.lng, event.lngLat.lat])
    }
    const canvas = map.getCanvas()
    map.on("click", handleMapClick)
    canvas.style.cursor = coordinatePicking ? "crosshair" : ""
    return () => {
      map.off("click", handleMapClick)
      canvas.style.cursor = ""
    }
  }, [coordinatePicking, onPickCoordinate])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    previewMarkerRef.current?.remove()
    previewMarkerRef.current = null
    if (!previewCoordinate || !coordinatePicking) return
    const markerElement = document.createElement("div")
    markerElement.className = "map-pick-preview-marker"
    markerElement.setAttribute("aria-hidden", "true")
    previewMarkerRef.current = new Marker({ element: markerElement, anchor: "bottom" }).setLngLat(previewCoordinate).addTo(map)
    return () => {
      previewMarkerRef.current?.remove()
      previewMarkerRef.current = null
    }
  }, [coordinatePicking, previewCoordinate])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const source = map.getSource("routes") as GeoJSONSource | undefined
    source?.setData(geojson)
  }, [geojson])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const source = map.getSource("transit-stops") as GeoJSONSource | undefined
    source?.setData(transitStopGeojson)
  }, [transitStopGeojson])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const verified = ["==", ["get", "geometryQuality"], "verified"] as FilterSpecification
    const reference = ["==", ["get", "geometryQuality"], "reference"] as FilterSpecification
    const schematic = ["==", ["get", "geometryQuality"], "schematic"] as FilterSpecification
    const quality = ["any", verified, reference] as FilterSpecification
    const directional = ["all", ["==", ["get", "directional"], true], quality] as FilterSpecification
    const filters: [string, FilterSpecification][] = [
      ["route-casing", routeFilter(quality, visibleModes)],
      ["route-lines-verified", routeFilter(verified, visibleModes)],
      ["route-lines-reference", routeFilter(reference, visibleModes)],
      ["route-lines-schematic", routeFilter(schematic, visibleModes)],
      ["route-arrows", routeFilter(directional, visibleModes)],
      ["transit-stop-baseline", routeFilter(["==", ["get", "scenarioRole"], "baseline"] as FilterSpecification, visibleModes)],
      ["transit-stop-source-baseline", routeFilter(["all", ["==", ["get", "scenarioRole"], "baseline"], ["==", ["get", "scope"], "source-route"]] as unknown as FilterSpecification, visibleModes)],
      ["transit-stop-points", routeFilter(["all", ["==", ["get", "scenarioRole"], "active"], ["==", ["get", "scope"], "journey"]] as unknown as FilterSpecification, visibleModes)],
      ["transit-stop-source-points", routeFilter(["all", ["==", ["get", "scenarioRole"], "active"], ["==", ["get", "scope"], "source-route"], ["get", "selected"]] as unknown as FilterSpecification, visibleModes)],
      ["transit-stop-sequence", routeFilter(["all", ["==", ["get", "scenarioRole"], "active"], ["==", ["get", "scope"], "journey"]] as unknown as FilterSpecification, visibleModes)],
      ["transit-stop-source-sequence", routeFilter(["all", ["==", ["get", "scenarioRole"], "active"], ["==", ["get", "scope"], "source-route"], ["get", "selected"]] as unknown as FilterSpecification, visibleModes)],
      ["transit-stop-selected-label", routeFilter(["all", ["==", ["get", "scenarioRole"], "active"], ["==", ["get", "selected"], true], ["==", ["get", "scope"], "journey"]] as unknown as FilterSpecification, visibleModes)],
    ]
    for (const [id, filter] of filters) if (map.getLayer(id)) map.setFilter(id, filter)
  }, [visibleModes, status])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const activePlaybackDay = playbackDay ?? day
    const timedSegments = [
      ...activePlaybackDay.legs.flatMap((leg) => {
        const timing = connectionTiming(activePlaybackDay, leg)
        return leg.segments.filter((segment) => visibleModes === null || visibleModes.includes(segment.mode)).map((segment) => ({ segment, departure: segment.departure ?? (leg.segments.length === 1 ? timing.departure : null), arrival: segment.arrival ?? (leg.segments.length === 1 ? timing.arrival : null) }))
      }),
      ...activePlaybackDay.activities.filter((activity) => activity.status !== "skipped").flatMap((activity) => (activity.segments ?? []).filter((segment) => visibleModes === null || visibleModes.includes(segment.mode)).map((segment) => ({ segment, departure: segment.departure, arrival: segment.arrival }))),
    ]
    const activePlayback = plannedPlaybackPosition(timedSegments.map(({ segment, departure, arrival }) => ({
      segment,
      departure,
      arrival,
      directionKnown: segment.geometryQuality === "verified" || (segment.geometryQuality === "reference" && segment.geometryDirection === "forward"),
    })), playbackTime)
    const position = activePlayback?.coordinate ?? null
    if (!position) {
      playbackMarkerRef.current?.remove()
      playbackMarkerRef.current = null
      playbackElementRef.current = null
      return
    }
    let cursor = playbackElementRef.current
    if (!cursor || !playbackMarkerRef.current) {
      cursor = document.createElement("div")
      cursor.className = "map-plan-playhead"
      cursor.setAttribute("role", "img")
      cursor.dataset.testid = "map-playback-position"
      playbackElementRef.current = cursor
      playbackMarkerRef.current = new Marker({ element: cursor, anchor: "center" }).setLngLat(position).addTo(map)
    }
    playbackMarkerRef.current.setLngLat(position)
    cursor.dataset.playbackDayId = activePlaybackDay.id
    cursor.dataset.playbackSegmentId = activePlayback?.segment.id ?? ""
    cursor.dataset.playbackMode = activePlayback?.segment.mode ?? "unknown"
    const playbackPaletteIndex = Math.max(0, paletteDays.findIndex((sourceDay) => sourceDay.id === activePlaybackDay.id))
    cursor.style.setProperty("--playback-color", routeColorBy === "mode"
      ? mapModeColor(activePlayback?.segment.mode ?? "unknown")
      : routePalette[playbackPaletteIndex % routePalette.length])
    cursor.dataset.coordinate = `${position[0].toFixed(6)},${position[1].toFixed(6)}`
    cursor.setAttribute("aria-label", `${locale === "ko" ? "계획 경로 위치" : "Planned route position"} · ${activePlayback ? modeLabel(activePlayback.segment.mode, locale) : ""} · ${String(Math.floor(playbackTime / 60)).padStart(2, "0")}:${String(playbackTime % 60).padStart(2, "0")} · ${locale === "ko" ? "실시간 위치 아님" : "not live location"}`)
    cursor.title = cursor.getAttribute("aria-label") ?? "Planned route position"
  }, [day, playbackDay, playbackTime, visibleModes, locale, mapViewport.center, routeColorBy, paletteDays, status])

  useEffect(() => () => {
    playbackMarkerRef.current?.remove()
    playbackMarkerRef.current = null
    playbackElementRef.current = null
  }, [])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (mapLoadReadyRef.current || map.isStyleLoaded()) syncRouteLabelMarker(map, routeLabelMarkerRef, shownDays, selectedLegId, selectedActivityId, activePlaces, locale, visibleModes, paletteDays, routeColorBy)
  }, [selectedLegId, selectedActivityId, shownDays, activePlaces, locale, visibleModes, paletteDays, routeColorBy])

  useEffect(() => {
    const map = mapRef.current
    const shownRouteDays = [...shownDays, ...comparisonVisibleDays]
    const routePoints = shownRouteDays.flatMap((shownDay) => [
      ...shownDay.legs.flatMap((leg) => leg.segments),
      ...shownDay.activities.filter((activity) => activity.status !== "skipped").flatMap((activity) => activity.segments ?? []),
    ]).filter((segment) => visibleModes === null || visibleModes.includes(segment.mode)).flatMap((segment) => mapSegmentCoordinates(segment) ?? [])
    const transitStopPoints = transitStopGeojson.features
      .filter((feature) => visibleModes === null || visibleModes.includes(feature.properties.mode))
      .map((feature) => feature.geometry.coordinates as MapCoordinate)
    const points = [...activePlaces.flatMap((place) => place.coordinate ? [place.coordinate] : []), ...routePoints, ...transitStopPoints]
    const layoutChanged = layoutKeyRef.current !== layoutKey
    layoutKeyRef.current = layoutKey
    if (!map || selectedRoute || points.length === 0) return
    let cancelled = false
    const fitActivePlaces = () => {
      if (cancelled) return
      map.resize()
      if (selectedPlace?.coordinate && selectedPlaceZoom !== null) {
        map.flyTo({ center: selectedPlace.coordinate, zoom: selectedPlaceZoom, duration: 500 })
        return
      }
      if (points.length === 1) {
        map.flyTo({ center: points[0], zoom: 14, duration: 500 })
        return
      }
      fitMapCoordinates(map, points, layoutKey, 14, "places", true)
    }
    const fitWhenReady = () => {
      if (cancelled) return
      if (mapLoadReadyRef.current || map.isStyleLoaded()) fitActivePlaces()
      else {
        map.once("load", fitWhenReady)
      }
    }
    const mobile = window.matchMedia("(max-width: 720px)").matches
    const sheet = mobile && layoutChanged ? document.getElementById("plan-pane") : null
    if (sheet) {
      let completed = false
      const finish = () => {
        if (completed || cancelled) return
        completed = true
        sheet.removeEventListener("transitionend", onTransitionEnd)
        fitWhenReady()
      }
      const onTransitionEnd = (event: TransitionEvent) => {
        if (event.target === sheet && event.propertyName === "height") finish()
      }
      sheet.addEventListener("transitionend", onTransitionEnd)
      const fallback = window.setTimeout(finish, 240)
      return () => {
        cancelled = true
        sheet.removeEventListener("transitionend", onTransitionEnd)
        window.clearTimeout(fallback)
        map.off("load", fitWhenReady)
      }
    }
    fitWhenReady()
    return () => {
      cancelled = true
      map.off("load", fitWhenReady)
    }
  }, [activePlaces, comparisonVisibleDays, day.id, layoutKey, offlineMapPack?.maxZoom, selectedPlace?.coordinate, selectedPlaceZoom, selectedRoute, shownDays, visibleModes, transitStopGeojson])

  useEffect(() => {
    if (mapContextKeyRef.current !== contextKey) {
      mapContextKeyRef.current = contextKey
      mapContextCenteredRef.current = false
    }
    const map = mapRef.current
    if (!map || selectedRoute || activePlaces.length > 0 || mapContextCenteredRef.current) return
    const contextSegments = (contextDays ?? [day]).flatMap((contextDay) => [
      ...contextDay.legs.flatMap((leg) => leg.segments),
      ...contextDay.activities.flatMap((activity) => activity.segments ?? []),
    ])
    const routePoint = contextSegments.map(mapSegmentCoordinates).find((coordinates) => coordinates?.length)?.[0]
    const contextPoint = places.find((place) => place.coordinate)?.coordinate ?? routePoint ?? (transitStopGeojson.features[0]?.geometry.coordinates as MapCoordinate | undefined)
    if (!contextPoint) return
    const centerFromContext = () => {
      if (mapContextCenteredRef.current) return
      mapContextCenteredRef.current = true
      map.flyTo({ center: contextPoint, zoom: 10, duration: 350 })
    }
    if (mapLoadReadyRef.current || map.isStyleLoaded()) centerFromContext()
    else map.once("load", centerFromContext)
    return () => { map.off("load", centerFromContext) }
  }, [activePlaces.length, contextDays, contextKey, day, places, selectedRoute, transitStopGeojson])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !selectedRoute) return
    const fitSelectedRoute = () => fitMapCoordinates(map, selectedRoute, layoutKey, Math.min(18, offlineDisplayZoomCap), "route", false)
    if (window.matchMedia("(max-width: 720px)").matches && layoutKey === "map") {
      const timer = window.setTimeout(fitSelectedRoute, 280)
      return () => window.clearTimeout(timer)
    }
    fitSelectedRoute()
  }, [layoutKey, offlineDisplayZoomCap, selectedActivityId, selectedLegId, selectedRoute])

  useEffect(() => {
    const map = mapRef.current
    if (!map || selectedRoute || !selectedPlace?.coordinate || selectedPlaceZoom === null) return
    const focus = () => map.flyTo({ center: selectedPlace.coordinate!, zoom: selectedPlaceZoom, duration: 450, offset: focusedPlaceOffset(map, layoutKey) })
    const settleSheet = layoutKey === "today" && window.matchMedia("(max-width: 720px)").matches
    const timer = window.setTimeout(focus, settleSheet ? 220 : 0)
    return () => window.clearTimeout(timer)
  }, [layoutKey, selectedActivityId, selectedPlace?.id, selectedPlace?.coordinate, selectedPlaceZoom, selectedRoute])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    markerRefs.current.forEach((marker) => marker.remove())
    const offsets = collisionOffsets(map, activePlaces, window.matchMedia("(max-width: 720px)").matches ? 44 : 56)
    markerRefs.current = activePlaces.map((place, index) => {
      const element = document.createElement("button")
      element.type = "button"
      element.className = "map-place-hit"
      element.dataset.placeId = place.id
      const stopPosition = stopOrderByPlaceId.get(place.id)
      if (stopPosition) {
        element.dataset.stopOrder = String(stopPosition.order)
        element.dataset.stopDayId = stopPosition.dayId
      }
      const [offsetX, offsetY] = offsets[index]
      const isDisplaced = offsetX !== 0 || offsetY !== 0
      const offsetDescription = locale === "ko"
        ? "겹치는 점을 분리하려고 핀을 이동했습니다. 작은 점이 저장된 좌표입니다."
        : "Pin offset to separate overlapping points; the small dot marks the stored coordinate."
      const stopDayLabel = stopPosition ? paletteDays.find((shownDay) => shownDay.id === stopPosition.dayId)?.label : null
      const visibleStopOrder = stopPosition ? String(stopPosition.order).padStart(2, "0") : null
      const visits = stopPosition?.visits ?? []
      const visitCount = visits.length
      const visitSummary = visits.map((visit) => {
        const index = paletteDays.findIndex((sourceDay) => sourceDay.id === visit.dayId)
        const dayNumber = index >= 0 ? index + 1 : 1
        return locale === "ko" ? `일 ${dayNumber} · ${String(visit.order).padStart(2, "0")}번` : `Day ${dayNumber} · stop ${String(visit.order).padStart(2, "0")}`
      }).join(", ")
      const visitOrderLabel = !stopPosition
        ? (locale === "ko" ? "방문 순서 미확인" : "Visit order unknown")
        : locale === "ko" ? `${stopDayLabel ? `${stopDayLabel} · ` : ""}방문 순서 ${visibleStopOrder}` : `${stopDayLabel ? `${stopDayLabel} · ` : ""}Stop ${visibleStopOrder}`
      const repeatDescription = visitCount > 1 ? (locale === "ko" ? ` · ${visitCount}회 방문 · ${visitSummary}` : ` · ${visitCount} visits · ${visitSummary}`) : ""
      const coordinateEvidence = place.evidence.find((evidence) => evidence.field === "coordinate")
      const entranceDescription = place.coordinateKind === "venue_entrance" && coordinateEvidence?.status === "verified"
        ? (locale === "ko" ? "출처 확인 장소 입구" : "Source-verified venue entrance")
        : place.coordinateKind === "venue_entrance"
          ? (locale === "ko" ? "미검증 입구 후보" : "Unverified entrance candidate")
          : (locale === "ko" ? "대표 지점 · 입구 미확인" : "Representative point · venue entrance unconfirmed")
      element.dataset.visitCount = String(visitCount || 1)
      element.dataset.visitOrders = visitSummary
      const baseAriaLabel = `${visitOrderLabel}: ${place.name}${repeatDescription} · ${entranceDescription}`
      const baseTitle = `${visitOrderLabel} · ${place.name}${repeatDescription} · ${entranceDescription}`
      element.dataset.baseAriaLabel = baseAriaLabel
      element.dataset.baseTitle = baseTitle
      element.dataset.offsetDescription = offsetDescription
      element.setAttribute("aria-label", `${baseAriaLabel}${isDisplaced ? `. ${offsetDescription}` : ""}`)
      element.title = `${baseTitle}${isDisplaced ? ` · ${offsetDescription}` : ""}`
      const leaderX = -offsetX
      const leaderY = -offsetY
      element.style.setProperty("--leader-x", `${leaderX}px`)
      element.style.setProperty("--leader-y", `${leaderY}px`)
      element.style.setProperty("--leader-length", `${Math.hypot(leaderX, leaderY)}px`)
      element.style.setProperty("--leader-angle", `${Math.atan2(leaderY, leaderX)}rad`)
      const point = document.createElement("span")
      point.className = `map-place-dot${stopPosition ? " has-stop-order" : ""}${place.id === day.activities.find((activity) => activity.id === selectedActivityId)?.placeId ? " is-selected" : ""}`
      if (visibleStopOrder) point.textContent = visibleStopOrder
      const placeDayIndex = shownDays.findIndex((shownDay) => shownDay.activities.some((activity) => activity.placeId === place.id))
      const stableDayIndex = stopPosition
        ? paletteDays.findIndex((shownDay) => shownDay.id === stopPosition.dayId)
        : paletteDays.findIndex((shownDay) => shownDay.activities.some((activity) => activity.placeId === place.id))
      point.style.setProperty("--day-accent", routePalette[Math.max(0, stableDayIndex >= 0 ? stableDayIndex : placeDayIndex) % routePalette.length])
      point.setAttribute("aria-hidden", "true")
      element.append(point)
      if (visitCount > 1) {
        const repeatBadge = document.createElement("span")
        repeatBadge.className = "map-place-repeat-count"
        repeatBadge.textContent = `×${visitCount}`
        repeatBadge.setAttribute("aria-hidden", "true")
        element.append(repeatBadge)
      }
      element.addEventListener("click", () => {
        const owningDay = shownDays.find((shownDay) => shownDay.id === day.id && shownDay.activities.some((activity) => activity.placeId === place.id && activity.status !== "skipped"))
          ?? shownDays.find((shownDay) => shownDay.activities.some((activity) => activity.placeId === place.id && activity.status !== "skipped"))
        const activity = owningDay?.activities.find((item) => item.placeId === place.id && item.status !== "skipped")
        if (activity && owningDay) onSelectActivity(activity.id, owningDay.id)
        else {
          const routeOwner = shownDays.flatMap((shownDay) => shownDay.legs.map((leg) => ({ shownDay, leg }))).find(({ leg }) => leg.segments.some((segment) => segment.fromPlaceId === place.id || segment.toPlaceId === place.id))
          if (routeOwner) onSelectLeg(routeOwner.leg.id, routeOwner.shownDay.id)
        }
      })
      return new Marker({ element, anchor: "center", offset: new MapPoint(offsetX, offsetY) }).setLngLat(place.coordinate!).addTo(map)
    })
    const updateMarkerOffsets = () => {
      const nextOffsets = collisionOffsets(map, activePlaces, window.matchMedia("(max-width: 720px)").matches ? 44 : 56)
      markerRefs.current.forEach((marker, index) => {
        const [offsetX, offsetY] = nextOffsets[index] ?? [0, 0]
        marker.setOffset(new MapPoint(offsetX, offsetY))
        const element = marker.getElement()
        const isDisplaced = offsetX !== 0 || offsetY !== 0
        const baseAriaLabel = element.dataset.baseAriaLabel ?? element.getAttribute("aria-label") ?? ""
        const baseTitle = element.dataset.baseTitle ?? element.title
        const offsetDescription = element.dataset.offsetDescription ?? ""
        element.style.setProperty("--leader-x", `${-offsetX}px`)
        element.style.setProperty("--leader-y", `${-offsetY}px`)
        element.style.setProperty("--leader-length", `${Math.hypot(offsetX, offsetY)}px`)
        element.style.setProperty("--leader-angle", `${Math.atan2(offsetY, offsetX)}rad`)
        element.setAttribute("aria-label", `${baseAriaLabel}${isDisplaced ? `. ${offsetDescription}` : ""}`)
        element.title = `${baseTitle}${isDisplaced ? ` · ${offsetDescription}` : ""}`
      })
    }
    placeMarkerLayoutRef.current = updateMarkerOffsets
    return () => {
      if (placeMarkerLayoutRef.current === updateMarkerOffsets) placeMarkerLayoutRef.current = () => {}
    }
  }, [activePlaces, day.activities, day.id, locale, mapDimensions, mapViewport.center, mapViewport.zoom, onSelectActivity, onSelectLeg, paletteDays, routeDetailsExpanded, selectedActivityId, shownDays, stopOrderByPlaceId])

  useEffect(() => {
    journeyEndpointMarkerRefs.current.forEach((marker) => marker.remove())
    journeyEndpointMarkerRefs.current = []
    const map = mapRef.current
    if (!map || status === "loading") return
    const endpoints = transitStopGeojson.features.filter((feature) =>
      feature.properties.scenarioRole === "active"
      && feature.properties.scope === "journey"
      && feature.properties.selected
      && feature.properties.endpointRole !== null
      && (visibleModes === null || visibleModes.includes(feature.properties.mode))
    )
    journeyEndpointMarkerRefs.current = endpoints.map((feature) => {
      const role = feature.properties.endpointRole!
      const sequence = String(feature.properties.sequence).padStart(2, "0")
      const roleLabel = role === "boarding" ? (locale === "ko" ? "승차" : "Board") : (locale === "ko" ? "하차" : "Exit")
      const name = feature.properties.name
      const evidenceLabel = locale === "ko" ? "출처 정류장 점 · 승하차 플랫폼/입구 미확인" : "Sourced stop point · platform or entrance unverified"
      const element = document.createElement("span")
      element.className = `map-journey-endpoint-marker ${role}`
      element.dataset.testid = "map-journey-endpoint-marker"
      element.dataset.endpointRole = role
      element.dataset.segmentId = feature.properties.segmentId
      element.style.setProperty("--route-color", feature.properties.color)
      element.textContent = `${role === "boarding" ? "B" : "E"}${sequence}`
      element.setAttribute("role", "img")
      element.setAttribute("aria-label", `${roleLabel} · ${name} · ${evidenceLabel}`)
      element.title = `${roleLabel} ${sequence} · ${name} · ${evidenceLabel}`
      const offsetX = role === "boarding" ? -12 : 12
      return new Marker({ element, anchor: "center", offset: new MapPoint(offsetX, -14) })
        .setLngLat(feature.geometry.coordinates as MapCoordinate)
        .addTo(map)
    })
    return () => {
      journeyEndpointMarkerRefs.current.forEach((marker) => marker.remove())
      journeyEndpointMarkerRefs.current = []
    }
  }, [locale, status, transitStopGeojson, visibleModes])

  useEffect(() => {
    transferEventMarkerRefs.current.forEach((marker) => marker.remove())
    transferEventMarkerRefs.current = []
    const map = mapRef.current
    if (!map || status === "loading") return

    const selectedLeg = selectedLegId ? day.legs.find((leg) => leg.id === selectedLegId) : null
    const selectedActivity = selectedActivityId ? day.activities.find((activity) => activity.id === selectedActivityId) : null
    const selectedSegments = [
      ...(selectedLeg?.segments.map((segment) => ({ segment, ownerId: selectedLeg.id })) ?? []),
      ...(selectedActivity?.segments?.map((segment) => ({ segment, ownerId: selectedActivity.id })) ?? []),
    ]
    const placeById = new Map(places.map((place) => [place.id, place]))

    for (const { segment, ownerId } of selectedSegments) {
      if (segment.mode !== "transfer" && segment.kind !== "transfer") continue
      if (visibleModes !== null && !visibleModes.includes(segment.mode)) continue

      const fromPlace = segment.fromPlaceId ? placeById.get(segment.fromPlaceId) : undefined
      const toPlace = segment.toPlaceId ? placeById.get(segment.toPlaceId) : undefined
      const pointForPlace = (place: Place | undefined, endpoint: "from" | "to" | "at") => {
        if (!place || !validMapPoint(place.coordinate)) return null
        const coordinateEvidence = place.evidence.find((item) => item.field === "coordinate")
        const pointPrecision = place.coordinateKind === "venue_entrance" && coordinateEvidence?.status === "verified"
          ? "Source-verified entrance point; platform and transfer passage remain unverified."
          : place.coordinateKind === "representative_point"
            ? "Representative point; entrance, platform and transfer passage remain unverified."
            : "Map point only; entrance, platform and transfer passage are unverified."
        return { coordinate: place.coordinate, placeId: place.id, name: locale === "ko" && place.localName ? place.localName : place.name, pointPrecision, coordinateQuality: String(coordinateEvidence?.status ?? "unknown"), endpoint }
      }
      let points = segment.fromPlaceId && segment.fromPlaceId === segment.toPlaceId
        ? [pointForPlace(fromPlace, "at")].filter((point): point is NonNullable<typeof point> => Boolean(point))
        : [pointForPlace(fromPlace, "from"), pointForPlace(toPlace, "to")].filter((point): point is NonNullable<typeof point> => Boolean(point))

      if (!points.length) {
        const sourcedStops = journeyTransitStopsForSegment(segment).filter((stop) => validMapPoint(stop.coordinate))
        if (sourcedStops.length) {
          const first = sourcedStops[0]
          const last = sourcedStops[sourcedStops.length - 1]
          const stopPoints = first.id === last.id ? [first] : [first, last]
          points = stopPoints.map((stop, stopIndex) => ({
            coordinate: stop.coordinate as MapCoordinate,
            placeId: stop.id,
            name: transitStopDisplayName(stop, locale),
            pointPrecision: `${stop.coordinateQuality === "verified" ? "Source-verified" : "Sourced reference"} stop point; platform, entrance and transfer passage remain unverified.`,
            coordinateQuality: stop.coordinateQuality,
            endpoint: stopPoints.length === 1 ? "at" as const : stopIndex === 0 ? "from" as const : "to" as const,
          }))
        }
      }

      const coincident = points.length === 2
        && points[0].coordinate[0] === points[1].coordinate[0]
        && points[0].coordinate[1] === points[1].coordinate[1]
      if (coincident) points = [{ ...points[0], endpoint: "at" }]

      for (const point of points) {
        const element = document.createElement("span")
        const selected = selectedSegmentId === segment.id
        element.className = `map-transfer-event-marker${selected ? " is-selected" : ""}`
        element.dataset.testid = "map-transfer-event-marker"
        element.dataset.segmentId = segment.id
        element.dataset.ownerId = ownerId
        element.dataset.placeId = point.placeId
        element.dataset.endpointRole = point.endpoint
        element.dataset.coordinateQuality = point.coordinateQuality
        element.style.setProperty("--route-color", routeColorBy === "mode" ? mapModeColor(segment.mode) : routePalette[Math.max(0, paletteDays.findIndex((item) => item.id === day.id)) % routePalette.length])
        const markerLabel = document.createElement("span")
        markerLabel.className = "map-transfer-event-marker-label"
        markerLabel.textContent = point.endpoint === "from"
          ? locale === "ko" ? "환승 · 출발" : "TRANSFER · FROM"
          : point.endpoint === "to"
            ? locale === "ko" ? "환승 · 도착" : "TRANSFER · TO"
            : locale === "ko" ? "환승 지점" : "TRANSFER"
        element.append(markerLabel)
        element.setAttribute("role", "img")
        const waitNote = segment.kind === "wait"
          ? segment.durationMinutes === null
            ? locale === "ko" ? "대기 시간 미확인." : "Wait time unknown."
            : locale === "ko" ? `대기 약 ${Math.round(segment.durationMinutes)}분.` : `Wait about ${Math.round(segment.durationMinutes)} minutes.`
          : ""
        const pathNote = mapSegmentCoordinates(segment)
          ? locale === "ko" ? "표시된 경로는 참고 형상입니다." : "The displayed path is a route reference."
          : locale === "ko" ? "환승 통로 경로는 지도에 표시하지 않았습니다." : "No transfer passage line is drawn."
        const description = `${locale === "ko" ? "환승 지점" : "Transfer point"} · ${point.name} · ${point.pointPrecision} ${pathNote} ${waitNote}`.trim()
        element.setAttribute("aria-label", description)
        element.title = description
        const displayCoordinate = collisionSafeLabelAnchor(map, point.coordinate, point.coordinate, point.coordinate, activePlaces, markerLabel.textContent ?? "TRANSFER", [], "map-transfer-event-marker") ?? point.coordinate
        const marker = new Marker({ element, anchor: "center" }).setLngLat(displayCoordinate).addTo(map)
        connectOffsetMarkerToPoint(map, marker, point.coordinate, displayCoordinate)
        transferEventMarkerRefs.current.push(marker)
      }
    }

    return () => {
      transferEventMarkerRefs.current.forEach((marker) => marker.remove())
      transferEventMarkerRefs.current = []
    }
  }, [activePlaces, day, locale, mapDimensions, mapViewport.center, mapViewport.zoom, paletteDays, places, routeColorBy, selectedActivityId, selectedLegId, selectedSegmentId, status, visibleModes])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const background = map.getLayer("background")
    if (background) map.setPaintProperty("background", "background-color", dark ? "#17191b" : "#e9e8e3")
    const raster = map.getLayer("base-raster")
    if (raster) {
      map.setPaintProperty("base-raster", "raster-opacity", dark ? 0.82 : 1)
      map.setPaintProperty("base-raster", "raster-saturation", dark ? -0.75 : -0.05)
      map.setPaintProperty("base-raster", "raster-brightness-min", 0)
      map.setPaintProperty("base-raster", "raster-brightness-max", dark ? 0.55 : 1)
    }
    const colors = [
      ["offline-earth", dark ? "#2a2c2e" : "#e8e7e1"],
      ["offline-landcover", dark ? "#282b29" : "#e3e3dc"],
      ["offline-landuse", dark ? "#292b2c" : "#ebeae5"],
      ["offline-water", dark ? "#303539" : "#dfe4e5"],
      ["offline-buildings", dark ? "#383a3b" : "#deddd6"],
      ["offline-roads", dark ? "#666a6b" : "#ffffff"],
      ["offline-boundaries", dark ? "#595d5f" : "#c2c0b8"],
    ] as const
    for (const [id, color] of colors) if (map.getLayer(id)) map.setPaintProperty(id, id === "offline-water" || id.startsWith("offline-land") || id === "offline-buildings" || id === "offline-earth" ? "fill-color" : "line-color", color)
    if (map.getLayer("offline-road-labels")) {
      map.setPaintProperty("offline-road-labels", "text-color", dark ? "#d5d5d1" : "#56585a")
      map.setPaintProperty("offline-road-labels", "text-halo-color", dark ? "#222426" : "#f8f7f2")
    }
    if (map.getLayer("offline-place-labels")) {
      map.setPaintProperty("offline-place-labels", "text-color", dark ? "#e2e2de" : "#3b3d3f")
      map.setPaintProperty("offline-place-labels", "text-halo-color", dark ? "#1c1e20" : "#f6f5f0")
    }
    if (map.getLayer("offline-water-labels")) {
      map.setPaintProperty("offline-water-labels", "text-color", dark ? "#aeb9bf" : "#667880")
      map.setPaintProperty("offline-water-labels", "text-halo-color", dark ? "#25292b" : "#e5e9e8")
    }
    if (map.getLayer("route-casing")) map.setPaintProperty("route-casing", "line-color", dark ? "#f0f1ef" : "#ffffff")
    if (map.getLayer("route-lines-schematic")) map.setPaintProperty("route-lines-schematic", "line-color", dark ? "#9b9da0" : "#777a7c")
  }, [dark])

  return (
    <section className="map-frame" aria-label="Trip map" data-map-idle={mapIdle ? "true" : "false"} data-map-center={mapViewport.center} data-map-zoom={mapViewport.zoom} data-map-dimensions={mapDimensions} data-map-segment-count={geojson.features.length - (baselineGeojson?.features.length ?? 0)} data-baseline-segment-count={baselineGeojson?.features.length ?? 0} data-transit-stop-count={transitStopGeojson.features.filter((feature) => feature.properties.scenarioRole === "active" && feature.properties.scope === "journey").length} data-transit-boarding-count={transitStopGeojson.features.filter((feature) => feature.properties.scenarioRole === "active" && feature.properties.scope === "journey" && feature.properties.endpointRole === "boarding").length} data-transit-exit-count={transitStopGeojson.features.filter((feature) => feature.properties.scenarioRole === "active" && feature.properties.scope === "journey" && feature.properties.endpointRole === "exit").length} data-source-route-stop-count={transitStopGeojson.features.filter((feature) => feature.properties.scenarioRole === "active" && feature.properties.scope === "source-route").length} data-visible-days={shownDays.length} data-visible-modes={visibleModes === null ? "all" : visibleModes.join(",")} data-route-color-by={routeColorBy} data-has-route-tray={routeEntries.length > 0} data-selected-day-id={day.id} data-selected-activity-id={selectedActivityId ?? ""} data-selected-leg-id={selectedLegId ?? ""} data-selected-segment-id={selectedSegmentId ?? ""} data-selected-route-geometry={selectedRoute ? "true" : "false"}>
      <div ref={container} className="map-canvas" />
      {selectedPlace?.coordinate && selectedPlaceZoom !== null && <button
        type="button"
        className="map-focus-button"
        aria-label={locale === "ko" ? "지도 점 보기" : "Focus point"}
        title={selectedCoordinateIsStale ? (locale === "ko" ? "지도 점 근거가 오래되었습니다 · 다시 확인하세요" : "Focus point with stale source evidence") : selectedCoordinateIsVerified && selectedPlace.coordinateKind === "venue_entrance" ? (locale === "ko" ? "출처로 확인한 장소 입구로 확대" : "Focus the source-verified venue entrance") : selectedCoordinateIsVerified ? (locale === "ko" ? "확인된 좌표로 확대 · 장소 입구와 다를 수 있음" : "Focus verified point · venue entrance may differ") : (locale === "ko" ? "확인되지 않은 지도 점으로 확대" : "Focus point · source not verified")}
        data-focus-coordinate={`${selectedPlace.coordinate[0].toFixed(5)},${selectedPlace.coordinate[1].toFixed(5)}`}
        data-focus-zoom={selectedPlaceZoom}
        onClick={() => {
          const map = mapRef.current
          if (map) map.flyTo({ center: selectedPlace.coordinate!, zoom: selectedPlaceZoom, duration: 450, offset: focusedPlaceOffset(map, layoutKey) })
        }}
      >
        <LocateFixed size={14} />
        <span>{locale === "ko" ? "지도 점 보기" : "Focus point"}</span>
      </button>}
      {status === "ready" && hasPlanEntries && !hasSourcedMapFeatures && <div className="map-empty-geometry" role="note" data-testid="map-no-sourced-geometry">
        <strong>{layoutKey === "today" ? locale === "ko" ? "오늘 지도에 표시할 장소나 경로가 없습니다" : "No places or routes mapped today" : locale === "ko" ? "아직 지도에 표시할 근거가 없습니다" : "Nothing is mapped yet"}</strong>
        <span>{locale === "ko" ? "출처가 있는 좌표나 경로 형태를 추가하면 표시됩니다. 이름만으로 핀을 만들지 않습니다." : "Add sourced coordinates or route geometry to place this itinerary on the map. Names alone do not create pins."}</span>
      </div>}
      <div className={`map-status${missingBasemap && status === "ready" ? " map-status-missing" : ""}`} role="status" data-testid="map-status" data-map-idle={mapIdle}>
        <span className={status === "ready" ? "status-dot is-ready" : "status-dot"} />
        <span className="map-status-label-full">{mapStatus}</span>
        <span className="map-status-label-compact" aria-hidden="true">{compactMapStatus}</span>
        {showOfflineMapAction && <button type="button" className="map-status-action" onClick={onOpenOfflineMaps} aria-label={label(locale, "offlineMaps")} title={label(locale, "offlineMaps")}><Download size={14} aria-hidden="true" /><span>{label(locale, "offlineMaps")}</span></button>}
        {showMapRetryAction && <button type="button" className="map-status-action" onClick={() => setRetryVersion((version) => version + 1)} aria-label={label(locale, "retryMap")} title={label(locale, "retryMap")}><RefreshCw size={14} aria-hidden="true" /><span>{label(locale, "retryMap")}</span></button>}
      </div>
      {(routeEntries.length > 0 || day.activities.length > 0 || day.legs.length > 0) && <div ref={routeTrayRef} className="map-route-tray" aria-label={allDays?.length ? (locale === "ko" ? "여행 지도 경로" : "Trip map routes") : (locale === "ko" ? "오늘 경로" : "Day routes")}>
        <div className="map-tray-title"><span>{allDays?.length ? (locale === "ko" ? `전체 여행 · ${shownDays.length}/${allDays.length}일` : `Trip · ${shownDays.length}/${allDays.length} days`) : day.label}</span><small data-testid="map-route-geometry-status" aria-label={routeGeometrySummary}><span className="map-route-geometry-full">{routeGeometrySummary}</span><span className="map-route-geometry-compact" aria-hidden="true">{compactRouteGeometrySummary}</span></small>{showOfflineMapAction && <button type="button" className="map-tray-offline-action" onClick={onOpenOfflineMaps} aria-label={label(locale, "offlineMaps")} title={label(locale, "offlineMaps")}><Download size={15} aria-hidden="true" /></button>}{showMapRetryAction && <button type="button" className="map-tray-retry-action" onClick={() => setRetryVersion((version) => version + 1)} aria-label={label(locale, "retryMap")} title={label(locale, "retryMap")}><RefreshCw size={15} aria-hidden="true" /></button>}<button type="button" className="map-tray-details-toggle" data-testid="map-route-details-toggle" aria-label={routeDetailsExpanded ? (locale === "ko" ? "간략히 · 경로 세부 정보 숨기기" : "Less · Hide journey details") : (locale === "ko" ? "경로 보기 · 경로 세부 정보 보기" : "Routes · Show journey details")} aria-expanded={routeDetailsExpanded} aria-controls="map-route-details" onClick={() => setRouteDetailsExpanded((expanded) => !expanded)}><span>{routeDetailsExpanded ? (locale === "ko" ? "간략히" : "Less") : (locale === "ko" ? "경로 보기" : "Routes")}</span><ChevronDown size={14} aria-hidden="true" /></button></div>
        <div className="map-color-control" role="group" aria-label={locale === "ko" ? "경로 색상 기준" : "Route colors by"}>
          <span>{locale === "ko" ? "색상 기준" : "Color by"}</span>
          <div className="map-color-switch">
            <button type="button" data-testid="route-color-day" aria-pressed={routeColorBy === "day"} className={routeColorBy === "day" ? "active" : ""} title={locale === "ko" ? "날짜별 경로 색상" : "Color routes by day"} onClick={() => setRouteColorBy("day")}><span className="map-color-swatch" aria-hidden="true">{routePalette.slice(0, 3).map((color, index) => <i key={index} style={{ backgroundColor: color }} />)}</span>{locale === "ko" ? "날짜" : "Day"}</button>
            <button type="button" data-testid="route-color-mode" aria-pressed={routeColorBy === "mode"} className={routeColorBy === "mode" ? "active" : ""} title={locale === "ko" ? "교통수단별 경로 색상" : "Color routes by travel mode"} onClick={() => setRouteColorBy("mode")}><span className="map-color-swatch" aria-hidden="true">{visibleModeNames.slice(0, 3).map((mode) => <i key={mode} style={{ backgroundColor: mapModeColor(mode) }} />)}</span>{locale === "ko" ? "교통수단" : <><span className="map-color-mode-full">Travel mode</span><span className="map-color-mode-compact">Mode</span></>}</button>
          </div>
          <span className="visually-hidden" aria-live="polite">{routeColorBy === "day" ? (locale === "ko" ? "경로 색상은 날짜를 나타냅니다" : "Route color represents day") : (locale === "ko" ? "경로 색상은 교통수단을 나타냅니다" : "Route color represents travel mode")}</span>
        </div>
        <details className="map-geometry-key" data-testid="map-geometry-key">
          <summary>{locale === "ko" ? "지도 범례" : "Map key"}</summary>
          <div className="map-geometry-key-items">
            <span className="map-geometry-key-item" title={locale === "ko" ? "출처로 확인된 경로" : "Source-verified route geometry"}><i className="map-key-line verified" aria-hidden="true" />{locale === "ko" ? "확인" : "Verified"}</span>
            <span className="map-geometry-key-item" title={locale === "ko" ? "경로 참고선 · 실제 경로나 실시간 안내가 아닙니다" : "Modeled route reference, not live directions"}><i className="map-key-line reference" aria-hidden="true" />{locale === "ko" ? "참고" : "Reference"}</span>
            <span className="map-geometry-key-item" title={locale === "ko" ? "관계만 보여 주는 도식이며 실제 경로가 아닙니다" : "Schematic connection, not a route"}><i className="map-key-line schematic" aria-hidden="true" />{locale === "ko" ? "도식" : "Schematic"}</span>
            <span className="map-geometry-key-item" title={locale === "ko" ? "위치를 알 수 없어 지도에 선을 그리지 않습니다" : "Unknown geometry is not drawn"}><i className="map-key-unknown" aria-hidden="true">×</i>{locale === "ko" ? "미확인" : "Unknown"}</span>
            <span className="map-geometry-key-item" title={locale === "ko" ? "화살표 방향을 뒷받침하는 출처 근거가 있습니다" : "Arrow indicates source-supported direction"}><i className="map-key-direction" aria-hidden="true">→</i>{locale === "ko" ? "방향" : "Direction"}</span>
            {transitStopGeojson.features.some((feature) => feature.properties.scope === "source-route") && <span className="map-geometry-key-item" title={locale === "ko" ? "선택한 경로의 출처 정류장 순서 · 여정 구간과 일치한다고 확인되지 않음" : "Sourced route stop order; not confirmed as stops used by this journey segment"}><i className="map-key-stop-source" aria-hidden="true" />{locale === "ko" ? "출처 경로 정류장" : "Source route stops"}</span>}
            {transitStopGeojson.features.some((feature) => feature.properties.endpointRole === "boarding") && <span className="map-geometry-key-item" title={locale === "ko" ? "B 승차 · E 하차. 출처 정류장 위치이며 승하차 플랫폼/입구는 확인되지 않았습니다." : "B board · E exit. Sourced stop points; platforms or entrances are unverified."}><i className="map-key-stop-endpoint" aria-hidden="true">B/E</i>{locale === "ko" ? "승차 / 하차" : "Board / exit"}</span>}
            {comparisonDays && <span className="map-geometry-key-item" title={locale === "ko" ? "비교용 기준 일정" : "Compared baseline scenario"}><i className="map-key-line baseline" aria-hidden="true" />{locale === "ko" ? "비교 일정" : "Compared plan"}</span>}
          </div>
        </details>
        {comparisonDays && visibleBaselineGeometryCount === 0 && <div className="map-tray-empty baseline-map-empty" role="status" data-testid="baseline-map-empty">{locale === "ko" ? "선택한 날짜와 교통수단의 비교 일정에 경로 참조가 없습니다." : "The comparison plan has no route geometry for these dates and modes."}</div>}
        {allDays && allDays.length > 1 && <div className="map-filter-strip" role="group" aria-label={locale === "ko" ? "표시할 날짜" : "Days shown"}>
          <button type="button" className={`map-filter-chip${visibleMapDayIds === null ? " active" : ""}`} aria-pressed={visibleMapDayIds === null} onClick={() => { setShowAllRoutes(false); setVisibleMapDayIds(null) }}>{locale === "ko" ? "전체" : "All"}</button>
          {allDays.map((mapDay, index) => {
            const active = visibleMapDayIds === null || visibleMapDayIds.includes(mapDay.id)
            const dateLabel = mapDay.date.slice(5).replace("-", "/")
            return <button type="button" key={mapDay.id} className={`map-filter-chip map-day-chip${active ? " active" : ""}`} aria-pressed={active} title={`${mapDay.label} · ${mapDay.date}`} onClick={() => {
              setShowAllRoutes(false)
              const shown = visibleMapDayIds ?? allDays.map((item) => item.id)
              const removing = shown.includes(mapDay.id)
              const next = removing ? shown.filter((id) => id !== mapDay.id) : [...shown, mapDay.id]
              if (next.length === 0) {
                setVisibleMapDayIds(null)
                onSelectDay(day.id)
                return
              }
              const nextIds = next.length === allDays.length ? null : next
              setVisibleMapDayIds(nextIds)
              const remaining = nextIds ?? allDays.map((item) => item.id)
              const preferred = !removing ? mapDay.id : day.id
              onSelectDay(remaining.includes(preferred) ? preferred : remaining[0])
            }}><i style={{ backgroundColor: routeColorBy === "day" ? routePalette[index % routePalette.length] : "var(--line-strong, var(--line))" }} aria-hidden="true" />{dateLabel}</button>
          })}
        </div>}
        {visibleModeNames.length > 1 && <div className="map-filter-strip mode-filter-strip" role="group" aria-label={locale === "ko" ? "표시할 교통수단" : "Travel modes shown"}>
          <button type="button" className={`map-filter-chip${visibleModes === null ? " active" : ""}`} aria-pressed={visibleModes === null} onClick={() => { setShowAllRoutes(false); setVisibleModes(null) }}>{locale === "ko" ? "전체" : "All modes"}</button>
          {visibleModeNames.map((mode) => {
            const active = visibleModes === null || visibleModes.includes(mode)
            return <button type="button" key={mode} data-mode={mode} className={`map-filter-chip${active ? " active" : ""}`} aria-pressed={active} onClick={() => {
              setShowAllRoutes(false)
              setVisibleModes((current) => {
                const next = current === null ? visibleModeNames.filter((item) => item !== mode) : current.includes(mode) ? current.filter((item) => item !== mode) : [...current, mode]
                return next.length === visibleModeNames.length ? null : next
              })
            }}>{routeColorBy === "mode" && <i style={{ backgroundColor: mapModeColor(mode) }} aria-hidden="true" />}{modeLabel(mode, locale)}</button>
          })}
        </div>}
        <div id="map-route-details" className={`map-route-details${routeDetailsExpanded ? " is-expanded" : ""}`}>
        {routeCount ? <>
          {(showAllRoutes ? routeEntries : routeEntries.slice(0, 3)).map((entry, index) => {
            const shortDate = entry.day.date.slice(5).replace("-", "/")
            const segmentRows = entry.segments.map((segment, segmentIndex) => {
              const endpoint = (side: "from" | "to") => {
                const placeId = side === "from" ? segment.fromPlaceId : segment.toPlaceId
                const place = places.find((item) => item.id === placeId)
                if (place) return locale === "ko" && place.localName ? place.localName : place.name
                const stop = side === "from" ? segment.boardAt : segment.exitAt
                return stop ?? (locale === "ko" ? "미확인" : "Unknown")
              }
              const from = endpoint("from")
              const to = endpoint("to")
              const endpointLabel = segment.fromPlaceId && segment.fromPlaceId === segment.toPlaceId
                ? `${locale === "ko" ? "장소" : "At"} ${from}`
                : `${from} → ${to}`
              const timing = segment.departure || segment.arrival
                ? `${segment.departure ?? (locale === "ko" ? "출발 미확인" : "depart unknown")} → ${segment.arrival ?? (locale === "ko" ? "도착 미확인" : "arrive unknown")}`
                : (locale === "ko" ? "시각 미확인" : "Time unknown")
              const duration = segment.durationMinutes === null
                ? (locale === "ko" ? "소요 시간 미확인" : "duration unknown")
                : `~${Math.round(segment.durationMinutes)} min · ${segment.durationStatus}`
              const boarding = segment.boardAt ? `${locale === "ko" ? "탑승" : "Board"} ${segment.boardAt}` : ""
              const exit = segment.exitAt ? `${locale === "ko" ? "하차" : "Exit"} ${segment.exitAt}` : ""
              const stopSequence = journeyTransitStopsForSegment(segment)
              const stopSummary = stopSequence.length
                ? `${locale === "ko" ? "정류장" : "Stops"} ${stopSequence.slice(0, 2).map((stop) => transitStopDisplayName(stop, locale)).join(" → ")}${stopSequence.length > 2 ? ` · +${stopSequence.length - 2}` : ""}`
                : ""
              return <span className="route-tray-step" key={segment.id} aria-label={`${segmentHeadingLabel(segment.mode, segment.kind, locale)} · ${endpointLabel} · ${timing} · ${duration} · ${routeSegmentGeometryLabel(segment, locale)}${boarding ? ` · ${boarding}` : ""}${exit ? ` · ${exit}` : ""}${stopSummary ? ` · ${stopSummary}` : ""}`}>
                <span className="route-tray-step-heading"><i style={{ backgroundColor: routeColorBy === "mode" ? mapModeColor(segment.mode) : routePalette[Math.max(0, paletteDays.findIndex((sourceDay) => sourceDay.id === entry.day.id)) % routePalette.length] }} aria-hidden="true" /><b>{String(segmentIndex + 1).padStart(2, "0")} {segmentHeadingLabel(segment.mode, segment.kind, locale)}</b><small>{routeSegmentGeometryLabel(segment, locale)}</small></span>
                <span className="route-tray-step-endpoints">{endpointLabel}</span>
                <span className="route-tray-step-timing">{timing} · {duration}</span>
                {(boarding || exit || stopSummary) && <span className="route-tray-step-stops">{[boarding, exit, stopSummary].filter(Boolean).join(" · ")}</span>}
              </span>
            })
            const common = <><span className="route-tray-mark" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span><span className="route-tray-copy"><small className="route-tray-day">{allDays?.length ? `${shortDate} · ` : ""}{entry.time ?? "—"}</small><strong>{entry.title}</strong>{segmentRows.length ? <span className="route-tray-steps">{segmentRows}</span> : <small>{entry.summary}</small>}</span></>
            return entry.kind === "leg"
              ? <button type="button" className={`route-tray-row${entry.id === selectedLegId ? " active" : ""}`} data-leg-id={entry.id} data-day-id={entry.day.id} data-modes={entry.modes.join(",")} data-segment-count={entry.segmentCount} key={`${entry.day.id}:${entry.id}`} title={`${entry.day.label} · ${entry.title}`} onClick={() => { setRouteDetailsExpanded(true); onSelectLeg(entry.id, entry.day.id) }}>{common}</button>
              : <button type="button" className={`route-tray-row${entry.id === selectedActivityId ? " active" : ""}`} data-activity-id={entry.id} data-day-id={entry.day.id} data-modes={entry.modes.join(",")} data-segment-count={entry.segmentCount} key={`${entry.day.id}:${entry.id}`} title={`${entry.day.label} · ${entry.title}`} onClick={() => onSelectActivity(entry.id, entry.day.id)}>{common}</button>
          })}
        </> : <div className="map-tray-empty">{locale === "ko" ? "선택한 날짜에 경로가 없습니다." : "No routes in the selected dates."}</div>}
          {routeCount > 3 && <button type="button" className="map-tray-more" aria-expanded={showAllRoutes} onClick={() => setShowAllRoutes((shown) => !shown)}>{showAllRoutes ? (locale === "ko" ? "경로 접기" : "Show fewer routes") : locale === "ko" ? `경로 ${routeCount - 3}개 더 보기` : `Show all ${routeCount} routes`}</button>}
        </div>
      </div>}
    </section>
  )
}
