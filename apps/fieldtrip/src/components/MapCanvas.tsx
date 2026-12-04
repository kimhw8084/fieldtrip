import { useEffect, useMemo, useRef, useState } from "react"
import { Download, LocateFixed, RefreshCw } from "lucide-react"
import { addProtocol, AttributionControl, LngLatBounds, Map as MapLibreMap, Marker, NavigationControl, Point as MapPoint, setWorkerUrl, type GeoJSONSource, type MapLayerMouseEvent, type MapMouseEvent, type StyleSpecification } from "maplibre-gl"
import mapWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url"
import { PMTiles, Protocol } from "pmtiles"
import type { Feature, FeatureCollection, Point as GeoJSONPoint } from "geojson"
import type { DayPlan, Place } from "@/domain/model"
import { selectedRouteCoordinates, type MapCoordinate } from "@/domain/map-camera"
import { buildMapRouteFeatures, mapSegmentCoordinates, routeGeometryCoverage, routeSegmentGeometryLabel, routeSegmentSummary } from "@/domain/map-routes"
import { connectionTiming } from "@/domain/schedule"
import type { OfflineMapPack } from "@/lib/database"
import { IndexedDbPackSource } from "@/lib/offline-pmtiles"
import { label, type Locale } from "@/domain/labels"

type Props = {
  day: DayPlan
  allDays?: DayPlan[]
  layoutKey: string
  places: Place[]
  selectedActivityId: string | null
  selectedLegId: string | null
  dark: boolean
  locale: Locale
  offlineMapPack: OfflineMapPack | null
  onlineBasemap: boolean
  coordinatePicking: boolean
  previewCoordinate: [number, number] | null
  onOfflinePackError: (pack: OfflineMapPack, message: string) => void
  onSelectActivity: (id: string) => void
  onSelectLeg: (id: string) => void
  onPickCoordinate: (coordinate: [number, number]) => void
  onMapCenterChange: (coordinate: [number, number]) => void
  onOpenOfflineMaps: () => void
}

const ONLINE_MAP_STYLE = "https://tiles.openfreemap.org/styles/positron"
const DARK_ONLINE_MAP_STYLE = "https://tiles.openfreemap.org/styles/dark"
let offlineProtocol: Protocol | null = null
setWorkerUrl(mapWorkerUrl)

function routeLayers(dark: boolean): NonNullable<StyleSpecification["layers"]> {
  return [
    { id: "route-casing", type: "line", source: "routes", filter: ["any", ["==", ["get", "geometryQuality"], "verified"], ["==", ["get", "geometryQuality"], "reference"]], paint: { "line-color": dark ? "#f0f1ef" : "#ffffff", "line-width": ["+", ["get", "weight"], 3], "line-offset": ["get", "offset"], "line-opacity": 0.9 } },
    { id: "route-lines-verified", type: "line", source: "routes", filter: ["==", ["get", "geometryQuality"], "verified"], layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": ["get", "color"], "line-width": ["get", "weight"], "line-offset": ["get", "offset"], "line-opacity": 1 } },
    { id: "route-lines-reference", type: "line", source: "routes", filter: ["==", ["get", "geometryQuality"], "reference"], layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": ["get", "color"], "line-width": ["get", "weight"], "line-offset": ["get", "offset"], "line-dasharray": [2, 1.4], "line-opacity": 0.88 } },
    { id: "route-lines-schematic", type: "line", source: "routes", filter: ["==", ["get", "geometryQuality"], "schematic"], layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": dark ? "#9b9da0" : "#777a7c", "line-width": ["get", "weight"], "line-offset": ["get", "offset"], "line-dasharray": [0.7, 2.2], "line-opacity": 0.76 } },
    { id: "route-arrows", type: "symbol", source: "routes", filter: ["all", ["==", ["get", "directional"], true], ["any", ["==", ["get", "geometryQuality"], "verified"], ["==", ["get", "geometryQuality"], "reference"]]], layout: { "symbol-placement": "line", "symbol-spacing": 160, "icon-image": "fieldtrip-arrow", "icon-size": 0.72, "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-ignore-placement": true } },
  ]
}

function addOnlineRouteOverlay(map: MapLibreMap, data: FeatureCollection, dark: boolean) {
  if (!map.getSource("routes")) map.addSource("routes", { type: "geojson", data })
  if (!map.hasImage("fieldtrip-arrow")) map.addImage("fieldtrip-arrow", makeArrowImage(), { pixelRatio: 2 })
  const firstSymbolLayer = map.getStyle().layers?.find((layer) => layer.type === "symbol")?.id
  for (const layer of routeLayers(dark)) {
    if (!map.getLayer(layer.id)) map.addLayer(layer, firstSymbolLayer)
  }
}

function installProtocol(pack: OfflineMapPack, onCorruption: (message: string) => void) {
  if (!offlineProtocol) {
    offlineProtocol = new Protocol()
    addProtocol("pmtiles", offlineProtocol.tile)
  }
  offlineProtocol.add(new PMTiles(new IndexedDbPackSource(pack, onCorruption)))
}

const routePalette = ["#51708b", "#9c624f", "#707a55", "#826d99", "#a08045", "#4b8584", "#a45d76", "#6e77a5", "#86704a", "#4d7780", "#9a6557"]

function measureRouteLabel(label: string) {
  const element = document.createElement("div")
  element.className = "map-route-label"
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

function collisionSafeLabelAnchor(map: MapLibreMap | undefined, anchor: [number, number], before: [number, number], after: [number, number], places: Place[], label: string, occupiedLabels: [number, number][] = []): [number, number] | null {
  if (!map) return anchor
  const mapRect = map.getContainer().getBoundingClientRect()
  const center = map.project(anchor)
  const beforePoint = map.project(before)
  const afterPoint = map.project(after)
  const dx = afterPoint.x - beforePoint.x
  const dy = afterPoint.y - beforePoint.y
  const length = Math.hypot(dx, dy) || 1
  const normalX = -dy / length
  const normalY = dx / length
  const { halfWidth, halfHeight } = measureRouteLabel(label)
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
    const markerPenalty = markerPoints.length && markerClearance < 0 ? 10_000 : 0
    const actualMarkerCollision = markerBoxes.some((box) => x + halfWidth >= box.left && x - halfWidth <= box.right && y + halfHeight >= box.top && y - halfHeight <= box.bottom)
    const labelPenalty = occupiedPoints.length && labelClearance < 0 ? 10_000 : 0
    return Math.min(markerClearance, labelClearance) - overlayPenalty - markerPenalty - (actualMarkerCollision ? 10_000 : 0) - labelPenalty - Math.hypot(offsetX, offsetY) * 0.18
  }
  const offset = offsets.reduce((best, candidate) => score(candidate) > score(best) ? candidate : best)
  if (score(offset) <= -5_000) return null
  return map.unproject(new MapPoint(center.x + offset[0], center.y + offset[1])).toArray()
}

function routeLabelGeoJson(days: DayPlan[], map: MapLibreMap | undefined, selectedLegId: string | null, selectedActivityId: string | null, places: Place[] = [], locale: Locale = "en") {
  const features: Feature<GeoJSONPoint>[] = []
  const occupiedLabels: [number, number][] = []
  for (const day of days) {
    for (const leg of day.legs) {
      if (!selectedLegId || leg.id !== selectedLegId) continue
      const timing = connectionTiming(day, leg)
      for (const [segmentIndex, segment] of leg.segments.entries()) {
        const coordinates = mapSegmentCoordinates(segment)
        if (!coordinates) continue
        const coordinateIndex = Math.floor((coordinates.length - 1) / 2)
        const departure = segment.departure ?? (leg.segments.length === 1 ? timing.departure : null)
        const arrival = segment.arrival ?? (leg.segments.length === 1 ? timing.arrival : null)
        const durationMinutes = segment.durationMinutes ?? (leg.segments.length === 1 ? timing.durationMinutes : null)
        const duration = durationMinutes === null ? (locale === "ko" ? "소요 시간 미확인" : "duration unknown") : `${Math.round(durationMinutes)} min${segment.durationStatus === "estimate" ? (locale === "ko" ? " 추정" : " est.") : ""}`
        const timingLabel = departure && arrival ? `${departure} → ${arrival} · ${duration}` : `depart ${departure ?? "—"} · arrive ${arrival ?? "—"} · ${duration}`
        const part = leg.segments.length > 1 ? ` · ${segmentIndex + 1}/${leg.segments.length}` : ""
        const labelTitle = leg.segments.length > 1 ? `${segmentIndex + 1}/${leg.segments.length} · ${segment.mode}` : leg.label
        const label = `${labelTitle}${part && leg.segments.length === 1 ? part : ""}\n${timingLabel}\n${routeSegmentGeometryLabel(segment, locale)}`
        let anchor: [number, number] | null = coordinates[coordinateIndex]
        const lineOffset = (days.indexOf(day) - (days.length - 1) / 2) * 2.5 + (day.legs.indexOf(leg) - (day.legs.length - 1) / 2) * 1.4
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
        features.push({ type: "Feature", id: `label:${leg.id}:${segment.id}`, properties: { routeId: leg.id, label, color: routePalette[days.indexOf(day) % routePalette.length] }, geometry: { type: "Point", coordinates: anchor } })
      }
    }
    const activity = day.activities.find((item) => item.id === selectedActivityId)
    if (!activity) continue
    for (const [segmentIndex, segment] of (activity.segments ?? []).entries()) {
      const coordinates = mapSegmentCoordinates(segment)
      if (!coordinates) continue
      const coordinateIndex = Math.floor((coordinates.length - 1) / 2)
      const departure = segment.departure ?? activity.targetStart
      const arrival = segment.arrival ?? activity.targetEnd
      const duration = segment.durationMinutes === null ? (locale === "ko" ? "소요 시간 미확인" : "duration unknown") : `${Math.round(segment.durationMinutes)} min${segment.durationStatus === "estimate" ? (locale === "ko" ? " 추정" : " est.") : ""}`
      const part = activity.segments!.length > 1 ? ` · ${segmentIndex + 1}/${activity.segments!.length}` : ""
      const timingLabel = departure && arrival ? `${departure} → ${arrival} · ${duration}` : `depart ${departure ?? "—"} · arrive ${arrival ?? "—"} · ${duration}`
      const label = `${activity.title}${part}\n${segment.mode} · ${timingLabel}\n${routeSegmentGeometryLabel(segment, locale)}`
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
      features.push({ type: "Feature", id: `label:activity:${activity.id}:${segment.id}`, properties: { routeId: activity.id, label, color: routePalette[days.indexOf(day) % routePalette.length] }, geometry: { type: "Point", coordinates: anchor } })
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
) {
  const features = routeLabelGeoJson(days, map, selectedLegId, selectedActivityId, places, locale).features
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
  const routeTrayRect = mobile && layoutKey === "map" ? document.querySelector(".map-route-tray")?.getBoundingClientRect() : undefined
  const visibleOverlays = (mobile && inspectorRect?.width && inspectorRect.height
    ? [inspectorRect]
    : [sheetRect, scrubberRect, routeTrayRect, inspectorRect]
  ).filter((rect): rect is DOMRect => Boolean(rect && rect.width > 0 && rect.height > 0))
  const visibleBottom = Math.min(mapRect.bottom, ...visibleOverlays.map((rect) => rect.top))
  const visibleHeight = Math.max(0, Math.min(mapRect.height, visibleBottom - mapRect.top))
  const inspectorRightInset = inspectorRect && inspectorRect.left < mapRect.right && inspectorRect.right > mapRect.left
    ? mapRect.right - Math.max(mapRect.left, inspectorRect.left) + 24
    : 100
  const topPadding = providerNoteRect && providerNoteRect.height > 0
    ? Math.max(mobile ? 24 : 100, providerNoteRect.bottom - mapRect.top + 40)
    : mobile ? 24 : 100
  const padding = mobile
    ? { top: topPadding, right: 24, bottom: mapRect.height - visibleHeight + 34, left: 24 }
    : { top: topPadding, right: inspectorRightInset, bottom: 180, left: 100 }
  if (frame) {
    frame.dataset.cameraTarget = target
    frame.dataset.cameraPadding = JSON.stringify(padding)
  }
  map.fitBounds(bounds, { padding, maxZoom, duration: 500, ...(mobile && offsetAboveMobileOverlays ? { offset: [0, -27] as [number, number] } : {}) })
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

function initialCenter(day: DayPlan, places: Place[], offlineMapPack: OfflineMapPack | null): [number, number] {
  if (offlineMapPack) return offlineMapPack.center
  const dayPlaceIds = new Set(day.activities.flatMap((activity) => activity.placeId ? [activity.placeId] : []))
  const points = places.filter((place) => dayPlaceIds.has(place.id) && place.coordinate).map((place) => place.coordinate!)
  if (!points.length) return [0, 0]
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
    ".map-top-controls > *, .map-provider-note, .map-status, .map-route-tray, .time-scrubber, .maplibregl-ctrl",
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
  centers.forEach((center, index) => {
    if (clearsControls(center.x, center.y) && clearsTargets(center.x, center.y, index)) return
    for (let radius = 48; radius <= 288; radius += 24) {
      let replacement: { x: number; y: number } | undefined
      for (let step = 0; step < 16; step += 1) {
        const angle = (Math.PI * 2 * step) / 16
        const x = center.x + Math.cos(angle) * radius
        const y = center.y + Math.sin(angle) * radius
        if (x < targetHalf + 4 || x > mapBounds.width - targetHalf - 4 || y < targetHalf + 4 || y > mapBounds.height - targetHalf - 4) continue
        if (!clearsControls(x, y)) continue
        if (!clearsTargets(x, y, index)) continue
        replacement = { x, y }
        break
      }
      if (!replacement) continue
      centers[index] = replacement
      offsets[index] = [Math.round(replacement.x - positions[index].x), Math.round(replacement.y - positions[index].y)]
      return
    }
  })
  return offsets
}

export function MapCanvas({ day, allDays, layoutKey, places, selectedActivityId, selectedLegId, dark, locale, offlineMapPack, onlineBasemap, coordinatePicking, previewCoordinate, onOfflinePackError, onSelectActivity, onSelectLeg, onPickCoordinate, onMapCenterChange, onOpenOfflineMaps }: Props) {
  const container = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MapLibreMap | null>(null)
  const lastViewRef = useRef<{ center: [number, number]; zoom: number } | null>(null)
  const markerRefs = useRef<Marker[]>([])
  const routeLabelMarkerRef = useRef<Marker[]>([])
  const previewMarkerRef = useRef<Marker | null>(null)
  const selectedLegIdRef = useRef(selectedLegId)
  const selectedActivityIdRef = useRef(selectedActivityId)
  const localeRef = useRef(locale)
  const coordinatePickingRef = useRef(coordinatePicking)
  const [status, setStatus] = useState<"loading" | "ready" | "offline" | "error">("loading")
  const [mapIdle, setMapIdle] = useState(false)
  const [retryVersion, setRetryVersion] = useState(0)
  const [mapViewport, setMapViewport] = useState<{ center: string; zoom: string }>({ center: "", zoom: "" })
  const [mapDimensions, setMapDimensions] = useState("")
  const [expandedRouteDayId, setExpandedRouteDayId] = useState<string | null>(null)
  const shownDays = useMemo(() => allDays?.length ? allDays : [day], [allDays, day])
  const shownDaysRef = useRef(shownDays)
  const activePlaces = useMemo(() => {
    const ids = new Set(shownDays.flatMap((shownDay) => shownDay.activities.flatMap((activity) => activity.status !== "skipped" ? [activity.placeId, activity.transport?.fromPlaceId, activity.transport?.toPlaceId].filter((placeId): placeId is string => Boolean(placeId)) : [])))
    return places.filter((place) => ids.has(place.id) && place.coordinate)
  }, [places, shownDays])
  const activePlacesRef = useRef(activePlaces)
  const layoutKeyRef = useRef(layoutKey)
  const selectedActivity = shownDays.flatMap((shownDay) => shownDay.activities).find((activity) => activity.id === selectedActivityId) ?? null
  const selectedPlace = selectedActivity?.placeId ? activePlaces.find((place) => place.id === selectedActivity.placeId) ?? null : null
  const selectedCoordinateEvidence = selectedPlace?.evidence.find((item) => item.field === "coordinate")
  const selectedCoordinateIsStale = selectedCoordinateEvidence?.status === "stale" || Boolean(selectedCoordinateEvidence?.validUntil && day.date > selectedCoordinateEvidence.validUntil.slice(0, 10))
  const selectedCoordinateIsVerified = selectedCoordinateEvidence?.status === "verified" && !selectedCoordinateIsStale
  const offlineDisplayZoomCap = offlineMapPack?.maxZoom ?? 19
  const selectedPlaceZoom = selectedPlace?.coordinate ? Math.min(selectedCoordinateIsVerified ? selectedPlace.coordinateKind === "venue_entrance" ? 17 : 15.5 : 13.5, offlineDisplayZoomCap) : null
  const selectedRoute = useMemo(() => selectedRouteCoordinates(shownDays, selectedLegId, selectedActivityId), [shownDays, selectedLegId, selectedActivityId])
  const geojson = useMemo(() => buildMapRouteFeatures(shownDays, selectedLegId, selectedActivityId), [shownDays, selectedLegId, selectedActivityId])
  const geojsonRef = useRef(geojson)
  const transportActivities = day.activities.filter((activity) => activity.status !== "skipped" && activity.transport)
    .sort((left, right) => Number(right.id === selectedActivityId) - Number(left.id === selectedActivityId))
  const routeCount = day.legs.length + transportActivities.length
  const expandedRouteList = expandedRouteDayId === day.id
  const routeCoverage = routeGeometryCoverage([day])
  const routeGeometrySummary = locale === "ko"
    ? `구간 ${routeCoverage.mapped}/${routeCoverage.total} · 확인 ${routeCoverage.verified} · 참고 ${routeCoverage.reference} · 도식 ${routeCoverage.schematic} · 미확인 ${routeCoverage.unknown}`
    : `${routeCoverage.mapped}/${routeCoverage.total} segments · ${routeCoverage.verified} verified · ${routeCoverage.reference} reference · ${routeCoverage.schematic} schematic · ${routeCoverage.unknown} unknown`
  const compactRouteGeometrySummary = locale === "ko"
    ? `${routeCoverage.mapped}/${routeCoverage.total} 구간 표시`
    : `${routeCoverage.mapped}/${routeCoverage.total} segments mapped`
  const hasPlanEntries = shownDays.some((shownDay) => shownDay.activities.length > 0 || shownDay.legs.length > 0)
  const hasSourcedMapFeatures = activePlaces.length > 0 || geojson.features.length > 0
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
  useEffect(() => { selectedLegIdRef.current = selectedLegId }, [selectedLegId])
  useEffect(() => { selectedActivityIdRef.current = selectedActivityId }, [selectedActivityId])
  useEffect(() => { localeRef.current = locale }, [locale])
  useEffect(() => { coordinatePickingRef.current = coordinatePicking }, [coordinatePicking])
  useEffect(() => { activePlacesRef.current = activePlaces }, [activePlaces])
  useEffect(() => { geojsonRef.current = geojson }, [geojson])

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
      },
      layers: [
        { id: "background", type: "background", paint: { "background-color": dark ? "#17191b" : "#e9e8e3" } },
        ...baseLayers,
        ...routeLayers(dark),
      ],
    }
    const lastView = lastViewRef.current
    const map = new MapLibreMap({
      container: mapContainer,
      center: lastView?.center ?? initialCenter(day, places, offlineMapPack),
      zoom: lastView?.zoom ?? (offlineMapPack ? Math.max(offlineMapPack.minZoom, Math.min(offlineMapPack.maxZoom, activePlaces.length > 2 ? 12 : 13)) : activePlaces.length > 0 ? activePlaces.length > 2 ? 12 : 13 : 1.5),
      maxZoom: offlineDisplayZoomCap,
      attributionControl: false,
      style: usesOnlineBasemap ? (dark ? DARK_ONLINE_MAP_STYLE : ONLINE_MAP_STYLE) : inlineStyle,
    })
    mapRef.current = map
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
      syncRouteLabelMarker(map, routeLabelMarkerRef, shownDaysRef.current, selectedLegIdRef.current, selectedActivityIdRef.current, activePlacesRef.current, localeRef.current)
    }
    const updateViewport = () => {
      const center = map.getCenter()
      lastViewRef.current = { center: [center.lng, center.lat], zoom: map.getZoom() }
      setMapViewport({ center: `${center.lng.toFixed(5)},${center.lat.toFixed(5)}`, zoom: map.getZoom().toFixed(2) })
      onMapCenterChange([center.lng, center.lat])
    }
    map.on("load", () => {
      if (usesOnlineBasemap) addOnlineRouteOverlay(map, geojsonRef.current, dark)
      else if (!map.hasImage("fieldtrip-arrow")) map.addImage("fieldtrip-arrow", makeArrowImage(), { pixelRatio: 2 })
      const routes = map.getSource("routes") as GeoJSONSource | undefined
      routes?.setData(geojsonRef.current)
      setStatus("ready")
      updateRouteLabel()
      updateViewport()
      const handleRouteClick = (event: MapLayerMouseEvent) => {
        if (coordinatePickingRef.current) return
        const properties = event.features?.[0]?.properties
        if (typeof properties?.legId === "string") onSelectLeg(properties.legId)
        else if (typeof properties?.activityId === "string") onSelectActivity(properties.activityId)
      }
      map.on("click", "route-lines-verified", handleRouteClick)
      map.on("click", "route-lines-reference", handleRouteClick)
      map.on("click", "route-lines-schematic", handleRouteClick)
    })
    map.on("movestart", () => setMapIdle(false))
    map.on("idle", () => setMapIdle(true))
    map.on("moveend", () => { updateRouteLabel(); updateViewport() })
    map.on("resize", updateRouteLabel)
    const routeLabelOverlayObserver = new ResizeObserver(() => requestAnimationFrame(updateRouteLabel))
    for (const element of document.querySelectorAll<HTMLElement>(".map-provider-note, .map-route-tray, .time-scrubber, .map-status, .map-top-controls, .map-focus-button, .maplibregl-ctrl, #plan-pane, .inspector")) routeLabelOverlayObserver.observe(element)
    const routeLabelAfterTransition = (event: Event) => {
      if (event.target instanceof Element && event.target.matches(".map-provider-note, .map-route-tray, .time-scrubber, .map-status, .map-top-controls, .map-focus-button, #plan-pane, .inspector, .map-region")) requestAnimationFrame(updateRouteLabel)
    }
    document.addEventListener("transitionend", routeLabelAfterTransition, true)
    let routeLabelLayoutTimer = 0
    const routeLabelLayoutObserver = new MutationObserver(() => {
      window.clearTimeout(routeLabelLayoutTimer)
      routeLabelLayoutTimer = window.setTimeout(() => requestAnimationFrame(updateRouteLabel), 420)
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
    if (map.loaded()) syncRouteLabelMarker(map, routeLabelMarkerRef, shownDays, selectedLegId, selectedActivityId, activePlaces, locale)
  }, [selectedLegId, selectedActivityId, shownDays, activePlaces, locale])

  useEffect(() => {
    const map = mapRef.current
    const points = activePlaces.flatMap((place) => place.coordinate ? [place.coordinate] : [])
    const layoutChanged = layoutKeyRef.current !== layoutKey
    layoutKeyRef.current = layoutKey
    if (!map || selectedRoute || points.length === 0) return
    const fitActivePlaces = () => {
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
      if (map.loaded()) fitActivePlaces()
      else map.once("idle", fitWhenReady)
    }
    const mobile = window.matchMedia("(max-width: 720px)").matches
    const sheet = mobile && layoutChanged ? document.getElementById("plan-pane") : null
    if (sheet) {
      let completed = false
      const finish = () => {
        if (completed) return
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
        sheet.removeEventListener("transitionend", onTransitionEnd)
        window.clearTimeout(fallback)
        map.off("idle", fitWhenReady)
      }
    }
    fitWhenReady()
    return () => { map.off("idle", fitWhenReady) }
  }, [activePlaces, day.id, layoutKey, offlineMapPack?.maxZoom, selectedPlace?.coordinate, selectedPlaceZoom, selectedRoute])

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
    map.flyTo({ center: selectedPlace.coordinate, zoom: selectedPlaceZoom, duration: 450 })
  }, [selectedActivityId, selectedPlace?.id, selectedPlace?.coordinate, selectedPlaceZoom, selectedRoute])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    markerRefs.current.forEach((marker) => marker.remove())
    const offsets = collisionOffsets(map, activePlaces, window.matchMedia("(max-width: 720px)").matches ? 44 : 56)
    markerRefs.current = activePlaces.map((place, index) => {
      const element = document.createElement("button")
      element.type = "button"
      element.className = "map-place-hit"
      const [offsetX, offsetY] = offsets[index]
      const isDisplaced = offsetX !== 0 || offsetY !== 0
      const offsetDescription = locale === "ko"
        ? "겹치는 점을 분리하려고 핀을 이동했습니다. 작은 점이 저장된 좌표입니다."
        : "Pin offset to separate overlapping points; the small dot marks the stored coordinate."
      element.setAttribute("aria-label", `${index + 1}. ${place.name}${isDisplaced ? `. ${offsetDescription}` : ""}`)
      element.title = isDisplaced ? `${place.name} · ${offsetDescription}` : place.name
      const leaderX = -offsetX
      const leaderY = -offsetY
      element.style.setProperty("--leader-x", `${leaderX}px`)
      element.style.setProperty("--leader-y", `${leaderY}px`)
      element.style.setProperty("--leader-length", `${Math.hypot(leaderX, leaderY)}px`)
      element.style.setProperty("--leader-angle", `${Math.atan2(leaderY, leaderX)}rad`)
      const point = document.createElement("span")
      point.className = `map-place-dot${place.id === day.activities.find((activity) => activity.id === selectedActivityId)?.placeId ? " is-selected" : ""}`
      const placeDayIndex = shownDays.findIndex((shownDay) => shownDay.activities.some((activity) => activity.placeId === place.id))
      point.style.setProperty("--day-accent", routePalette[Math.max(0, placeDayIndex) % routePalette.length])
      point.setAttribute("aria-hidden", "true")
      element.append(point)
      element.addEventListener("click", () => {
        const activity = shownDays.flatMap((shownDay) => shownDay.activities).find((item) => item.placeId === place.id && item.status !== "skipped")
        if (activity) onSelectActivity(activity.id)
      })
      return new Marker({ element, anchor: "center", offset: new MapPoint(offsetX, offsetY) }).setLngLat(place.coordinate!).addTo(map)
    })
  }, [activePlaces, day.activities, locale, mapDimensions, mapViewport.center, mapViewport.zoom, onSelectActivity, selectedActivityId, shownDays])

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
    <section className="map-frame" aria-label="Trip map" data-map-center={mapViewport.center} data-map-zoom={mapViewport.zoom} data-map-dimensions={mapDimensions} data-map-segment-count={geojson.features.length} data-has-route-tray={day.activities.length > 0 || day.legs.length > 0} data-selected-route-geometry={selectedRoute ? "true" : "false"}>
      <div ref={container} className="map-canvas" />
      {selectedPlace?.coordinate && selectedPlaceZoom !== null && <button
        type="button"
        className="map-focus-button"
        aria-label={locale === "ko" ? "지도 점 보기" : "Focus point"}
        title={selectedCoordinateIsStale ? (locale === "ko" ? "지도 점 근거가 오래되었습니다 · 다시 확인하세요" : "Focus point with stale source evidence") : selectedCoordinateIsVerified && selectedPlace.coordinateKind === "venue_entrance" ? (locale === "ko" ? "출처로 확인한 장소 입구로 확대" : "Focus the source-verified venue entrance") : selectedCoordinateIsVerified ? (locale === "ko" ? "확인된 좌표로 확대 · 장소 입구와 다를 수 있음" : "Focus verified point · venue entrance may differ") : (locale === "ko" ? "확인되지 않은 지도 점으로 확대" : "Focus point · source not verified")}
        data-focus-coordinate={`${selectedPlace.coordinate[0].toFixed(5)},${selectedPlace.coordinate[1].toFixed(5)}`}
        data-focus-zoom={selectedPlaceZoom}
        onClick={() => mapRef.current?.flyTo({ center: selectedPlace.coordinate!, zoom: selectedPlaceZoom, duration: 450 })}
      >
        <LocateFixed size={14} />
        <span>{locale === "ko" ? "지도 점 보기" : "Focus point"}</span>
      </button>}
      {status === "ready" && hasPlanEntries && !hasSourcedMapFeatures && <div className="map-empty-geometry" role="note" data-testid="map-no-sourced-geometry">
        <strong>{locale === "ko" ? "아직 지도에 표시할 근거가 없습니다" : "Nothing is mapped yet"}</strong>
        <span>{locale === "ko" ? "출처가 있는 좌표나 경로 형태를 추가하면 표시됩니다. 이름만으로 핀을 만들지 않습니다." : "Add sourced coordinates or route geometry to place this itinerary on the map. Names alone do not create pins."}</span>
      </div>}
      <div className={`map-status${missingBasemap && status === "ready" ? " map-status-missing" : ""}`} role="status" data-testid="map-status" data-map-idle={mapIdle}>
        <span className={status === "ready" ? "status-dot is-ready" : "status-dot"} />
        <span className="map-status-label-full">{mapStatus}</span>
        <span className="map-status-label-compact" aria-hidden="true">{compactMapStatus}</span>
        {showOfflineMapAction && <button type="button" className="map-status-action" onClick={onOpenOfflineMaps} aria-label={label(locale, "offlineMaps")} title={label(locale, "offlineMaps")}><Download size={14} aria-hidden="true" /><span>{label(locale, "offlineMaps")}</span></button>}
        {showMapRetryAction && <button type="button" className="map-status-action" onClick={() => setRetryVersion((version) => version + 1)} aria-label={label(locale, "retryMap")} title={label(locale, "retryMap")}><RefreshCw size={14} aria-hidden="true" /><span>{label(locale, "retryMap")}</span></button>}
      </div>
      {(day.activities.length > 0 || day.legs.length > 0) && <div className="map-route-tray" aria-label="Route references for this day">
        <div className="map-tray-title"><span>{day.label}</span><small data-testid="map-route-geometry-status" aria-label={routeGeometrySummary}><span className="map-route-geometry-full">{routeGeometrySummary}</span><span className="map-route-geometry-compact" aria-hidden="true">{compactRouteGeometrySummary}</span></small>{showOfflineMapAction && <button type="button" className="map-tray-offline-action" onClick={onOpenOfflineMaps} aria-label={label(locale, "offlineMaps")} title={label(locale, "offlineMaps")}><Download size={15} aria-hidden="true" /></button>}{showMapRetryAction && <button type="button" className="map-tray-retry-action" onClick={() => setRetryVersion((version) => version + 1)} aria-label={label(locale, "retryMap")} title={label(locale, "retryMap")}><RefreshCw size={15} aria-hidden="true" /></button>}</div>
        {routeCount ? <>
          {(expandedRouteList ? day.legs : day.legs.slice(0, 3)).map((leg) => {
          const segmentSummary = leg.segments.map((segment) => routeSegmentSummary(segment, locale)).join(" · ") || (locale === "ko" ? "경로 정보 미확인" : "Route details unknown")
          return <button type="button" className={`route-tray-row${leg.id === selectedLegId ? " active" : ""}`} data-leg-id={leg.id} key={leg.id} onClick={() => onSelectLeg(leg.id)}>
            <span className="route-tray-mark" aria-hidden="true">↗</span>
            <span className="route-tray-copy"><strong>{leg.label}</strong><small>{segmentSummary}</small></span>
          </button>
          })}
          {(expandedRouteList ? transportActivities : transportActivities.slice(0, Math.max(0, 3 - day.legs.length))).map((activity) => {
            const segmentSummary = activity.segments?.map((segment) => routeSegmentSummary(segment, locale)).join(" · ") || (locale === "ko" ? "경로 정보 미확인" : "Route details unknown")
            return <button type="button" className={`route-tray-row${activity.id === selectedActivityId ? " active" : ""}`} data-activity-id={activity.id} key={activity.id} onClick={() => onSelectActivity(activity.id)}>
              <span className="route-tray-mark" aria-hidden="true">↗</span>
              <span className="route-tray-copy"><strong>{activity.title}</strong><small>{segmentSummary}</small></span>
            </button>
          })}
        </> : <div className="map-tray-empty">No route references are attached to this date.</div>}
          {routeCount > 3 && <button type="button" className="map-tray-more" aria-expanded={expandedRouteList} onClick={() => setExpandedRouteDayId(expandedRouteList ? null : day.id)}>{expandedRouteList ? (locale === "ko" ? "경로 접기" : "Show fewer routes") : locale === "ko" ? `경로 ${routeCount - 3}개 더 보기` : `Show all ${routeCount} route references`}</button>}
      </div>}
    </section>
  )
}
