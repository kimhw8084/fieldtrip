import type { Activity, DayPlan, Place, RouteLeg, Segment, TransportMode } from "./model"

export const MLIT_RAIL_SOURCE_URL = "https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-2025.html"
export const MLIT_HOKKAIDO_BOUNDARY_SOURCE_URL = "https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N03-2026.html"
export const MLIT_RAIL_LICENSE_URL = "https://nlftp.mlit.go.jp/ksj/other/agreement.html"
export const MLIT_RAIL_ATTRIBUTION = "National Land Numerical Information (Railway data, N02-25), Ministry of Land, Infrastructure, Transport and Tourism, Japan. Hokkaido region selected using National Land Numerical Information (Administrative Areas, N03-2026). Filtered and processed by Fieldtrip."

type Coordinate = [number, number]

export interface MlitRailSection {
  category: string
  line: string
  operator: string
  coordinates: Coordinate[]
}

export interface MlitRailStation {
  category: string
  line: string
  operator: string
  name: string
  code: string
  coordinates: Coordinate[]
}

export interface MlitRailNetwork {
  source: string
  sourceUrl: string
  attribution: string
  license: string
  licenseUrl: string
  archiveSha256: string
  releaseThrough: string
  accessedAt: string
  regionBoundary?: {
    source: string
    sourceUrl: string
    archiveSha256: string
    releaseThrough: string
    accessedAt: string
    license: string
    licenseUrl: string
  }
  processing: string
  sections: MlitRailSection[]
  stations: MlitRailStation[]
}

export interface MlitRailRouteCandidate {
  id: string
  category: string
  routeName: string
  operatorName: string
  originName: string
  destinationName: string
  originStationCode: string
  destinationStationCode: string
  distanceKm: number
  geometry: Coordinate[]
  sourceUrl: string
  licenseUrl: string
  attribution: string
  releaseThrough: string
  archiveSha256: string
  note: string
}

export function attachMlitRailCorridorReference(
  existing: Segment | undefined,
  endpoints: { id: string; fromPlaceId: string | null; toPlaceId: string | null; mode: TransportMode },
  candidate: MlitRailRouteCandidate,
): Segment {
  const sourceName = `${candidate.routeName} · ${candidate.operatorName} · MLIT N02-25`.slice(0, 240)
  const mlitNote = `Official rail corridor reference: ${candidate.routeName} · ${candidate.operatorName}. Service, trip-specific station alignment, journey distance, schedule, duration and live status remain unverified.`
  const note = existing?.note.trim()
    ? `${existing.note.trim()} ${mlitNote}`.slice(0, 2400)
    : `${candidate.note} ${mlitNote}`.slice(0, 2400)
  return {
    ...(existing ?? {}),
    id: existing?.id ?? endpoints.id,
    kind: "ride",
    mode: endpoints.mode,
    fromPlaceId: endpoints.fromPlaceId,
    toPlaceId: endpoints.toPlaceId,
    departure: existing?.departure ?? null,
    arrival: existing?.arrival ?? null,
    durationMinutes: existing?.durationMinutes ?? null,
    durationStatus: existing?.durationStatus ?? "unknown",
    distanceKm: existing?.distanceKm ?? null,
    geometry: candidate.geometry,
    geometryQuality: "reference",
    geometryDirection: "forward",
    geometrySourceUrl: candidate.sourceUrl,
    geometrySourceName: sourceName,
    geometrySourceModel: null,
    geometrySourceRevision: candidate.releaseThrough,
    geometryDistanceKm: candidate.distanceKm,
    geometryDurationMinutes: null,
    geometryEndpointSnapMeters: null,
    boardAt: existing?.boardAt ?? candidate.originName,
    exitAt: existing?.exitAt ?? candidate.destinationName,
    operatorPolicy: existing?.operatorPolicy ?? null,
    sourceUrl: existing?.sourceUrl ?? null,
    sourceName: existing?.sourceName ?? null,
    note,
  }
}

export interface MlitRailDayRouteCandidate {
  legId: string
  legLabel: string
  target: { kind: "leg"; legId: string } | { kind: "leg-segment"; legId: string; segmentId: string } | { kind: "activity-segment"; activityId: string; segmentId: string }
  originName: string
  destinationName: string
  candidate: MlitRailRouteCandidate
}

export type MlitRailMatch =
  | { status: "matched"; candidates: MlitRailRouteCandidate[] }
  | { status: "none"; reason: "unsupported-mode" | "station-name-unknown" | "no-shared-line" | "no-connected-geometry" }

type RouteKey = string
type GraphNode = { coordinate: Coordinate; edges: Map<number, number> }
type StationAnchor = { node: number; point: Coordinate; snapMeters: number }

const modeCategories: Partial<Record<TransportMode, ReadonlySet<string>>> = {
  rail: new Set(["11", "12"]),
  metro: new Set(["16"]),
}

export function normalizeMlitStationName(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFKC")
    .trim()
    .replace(/駅$/u, "")
    .replace(/[\s\u3000・·・‐‑‒–—―()（）［］【】]/gu, "")
    .toLocaleLowerCase("ja-JP")
}

function routeKey(station: Pick<MlitRailStation, "category" | "operator" | "line">): RouteKey {
  return `${station.category}\u001f${station.operator}\u001f${station.line}`
}

function coordinateKey([longitude, latitude]: Coordinate): string {
  return `${longitude.toFixed(6)},${latitude.toFixed(6)}`
}

function distanceMeters(left: Coordinate, right: Coordinate): number {
  const radians = Math.PI / 180
  const latitudeDelta = (right[1] - left[1]) * radians
  const longitudeDelta = (right[0] - left[0]) * radians
  const latitude1 = left[1] * radians
  const latitude2 = right[1] * radians
  const arc = 2 * Math.asin(Math.sqrt(
    Math.sin(latitudeDelta / 2) ** 2 + Math.cos(latitude1) * Math.cos(latitude2) * Math.sin(longitudeDelta / 2) ** 2,
  ))
  return 6_371_008.8 * arc
}

class MinHeap {
  private readonly values: { node: number; distance: number }[] = []

  push(item: { node: number; distance: number }) {
    this.values.push(item)
    let index = this.values.length - 1
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2)
      if (this.values[parent].distance <= item.distance) break
      this.values[index] = this.values[parent]
      index = parent
    }
    this.values[index] = item
  }

  pop() {
    const first = this.values[0]
    const last = this.values.pop()
    if (!last || this.values.length === 0) return first
    let index = 0
    while (true) {
      const left = 2 * index + 1
      const right = left + 1
      if (left >= this.values.length) break
      const child = right < this.values.length && this.values[right].distance < this.values[left].distance ? right : left
      if (this.values[child].distance >= last.distance) break
      this.values[index] = this.values[child]
      index = child
    }
    this.values[index] = last
    return first
  }

  get size() { return this.values.length }
}

function buildGraph(sections: MlitRailSection[]) {
  const nodes: GraphNode[] = []
  const nodeIds = new Map<string, number>()
  const addNode = (coordinate: Coordinate) => {
    const key = coordinateKey(coordinate)
    const existing = nodeIds.get(key)
    if (existing !== undefined) return existing
    const id = nodes.length
    nodes.push({ coordinate, edges: new Map() })
    nodeIds.set(key, id)
    return id
  }

  for (const section of sections) {
    const coordinates = section.coordinates
    for (let index = 1; index < coordinates.length; index += 1) {
      const previous = coordinates[index - 1]
      const current = coordinates[index]
      const left = addNode(previous)
      const right = addNode(current)
      if (left === right) continue
      const distance = distanceMeters(previous, current)
      const currentDistance = nodes[left].edges.get(right)
      if (currentDistance === undefined || distance < currentDistance) {
        nodes[left].edges.set(right, distance)
        nodes[right].edges.set(left, distance)
      }
    }
  }

  return { nodes, nodeIds }
}

function stationAnchors(station: MlitRailStation, graph: ReturnType<typeof buildGraph>): StationAnchor[] {
  const anchors: StationAnchor[] = []
  for (const point of station.coordinates) {
    let closestNode: number | null = null
    let closestDistance = Number.POSITIVE_INFINITY
    for (const [key, node] of graph.nodeIds) {
      const distance = distanceMeters(point, graph.nodes[node].coordinate)
      if (distance < closestDistance) {
        closestNode = node
        closestDistance = distance
      }
      if (key === coordinateKey(point)) break
    }
    if (closestNode !== null && closestDistance <= 25 && !anchors.some((anchor) => anchor.node === closestNode)) {
      anchors.push({ node: closestNode, point, snapMeters: closestDistance })
    }
  }
  return anchors
}

function shortestPath(graph: ReturnType<typeof buildGraph>, starts: StationAnchor[], destinations: StationAnchor[]) {
  if (!starts.length || !destinations.length) return null
  const distances = new Float64Array(graph.nodes.length)
  distances.fill(Number.POSITIVE_INFINITY)
  const previous = new Int32Array(graph.nodes.length)
  previous.fill(-1)
  const originAnchor = new Map<number, StationAnchor>()
  const destinationByNode = new Map(destinations.map((anchor) => [anchor.node, anchor]))
  const heap = new MinHeap()
  for (const anchor of starts) {
    const distance = anchor.snapMeters
    if (distance >= distances[anchor.node]) continue
    distances[anchor.node] = distance
    originAnchor.set(anchor.node, anchor)
    heap.push({ node: anchor.node, distance })
  }

  let end = -1
  let endAnchor: StationAnchor | null = null
  while (heap.size > 0) {
    const current = heap.pop()
    if (!current || current.distance !== distances[current.node]) continue
    const destination = destinationByNode.get(current.node)
    if (destination) {
      end = current.node
      endAnchor = destination
      break
    }
    for (const [neighbor, edgeDistance] of graph.nodes[current.node].edges) {
      const nextDistance = current.distance + edgeDistance
      if (nextDistance >= distances[neighbor]) continue
      distances[neighbor] = nextDistance
      previous[neighbor] = current.node
      originAnchor.set(neighbor, originAnchor.get(current.node)!)
      heap.push({ node: neighbor, distance: nextDistance })
    }
  }
  if (end < 0 || !endAnchor) return null

  const pathNodes: number[] = []
  let cursor = end
  while (cursor >= 0) {
    pathNodes.push(cursor)
    cursor = previous[cursor]
  }
  pathNodes.reverse()
  const startAnchor = originAnchor.get(end)
  if (!startAnchor) return null
  const geometry = [startAnchor.point, ...pathNodes.map((node) => graph.nodes[node].coordinate), endAnchor.point]
    .filter((coordinate, index, points) => index === 0 || coordinateKey(coordinate) !== coordinateKey(points[index - 1]))
  return { geometry, distanceMeters: distances[end] + endAnchor.snapMeters }
}

export function findMlitRailRouteCandidates(network: MlitRailNetwork, originName: string | null | undefined, destinationName: string | null | undefined, mode: TransportMode): MlitRailMatch {
  const categories = modeCategories[mode]
  if (!categories) return { status: "none", reason: "unsupported-mode" }
  const origin = normalizeMlitStationName(originName)
  const destination = normalizeMlitStationName(destinationName)
  if (!origin || !destination || origin === destination) return { status: "none", reason: "station-name-unknown" }

  const allowedStations = network.stations.filter((station) => categories.has(station.category))
  const originStations = allowedStations.filter((station) => normalizeMlitStationName(station.name) === origin)
  const destinationStations = allowedStations.filter((station) => normalizeMlitStationName(station.name) === destination)
  if (!originStations.length || !destinationStations.length) return { status: "none", reason: "station-name-unknown" }

  const destinationRoutes = new Set(destinationStations.map(routeKey))
  const sharedRoutes = new Set(originStations.map(routeKey).filter((key) => destinationRoutes.has(key)))
  if (!sharedRoutes.size) return { status: "none", reason: "no-shared-line" }

  const result: MlitRailRouteCandidate[] = []
  for (const key of sharedRoutes) {
    const originMatches = originStations.filter((station) => routeKey(station) === key)
    const destinationMatches = destinationStations.filter((station) => routeKey(station) === key)
    const first = originMatches[0]
    const routeSections = network.sections.filter((section) => routeKey(section) === key)
    const graph = buildGraph(routeSections)
    let best: { geometry: Coordinate[]; distanceMeters: number; originStation: MlitRailStation; destinationStation: MlitRailStation } | null = null
    for (const originStation of originMatches) {
      for (const destinationStation of destinationMatches) {
        const path = shortestPath(graph, stationAnchors(originStation, graph), stationAnchors(destinationStation, graph))
        if (path && (!best || path.distanceMeters < best.distanceMeters)) {
          best = { ...path, originStation, destinationStation }
        }
      }
    }
    if (!best) continue
    const stationPairKey = `${best.originStation.code}:${best.destinationStation.code}`
    result.push({
      id: `mlit-n02-25:${encodeURIComponent(key)}:${stationPairKey}`,
      category: first.category,
      routeName: first.line,
      operatorName: first.operator,
      originName: best.originStation.name,
      destinationName: best.destinationStation.name,
      originStationCode: best.originStation.code,
      destinationStationCode: best.destinationStation.code,
      distanceKm: best.distanceMeters / 1000,
      geometry: best.geometry,
      sourceUrl: network.sourceUrl,
      licenseUrl: network.licenseUrl,
      attribution: MLIT_RAIL_ATTRIBUTION,
      releaseThrough: network.releaseThrough,
      archiveSha256: network.archiveSha256,
      note: `Official ${network.releaseThrough} infrastructure geometry, locally matched by exact station names and line/operator. ${network.regionBoundary ? `Hokkaido region filtering uses ${network.regionBoundary.source}.` : "The test fixture does not record a region boundary source."} This is a corridor reference only; travel time, train service, platform, access and live status are unknown.`,
    })
  }

  if (!result.length) return { status: "none", reason: "no-connected-geometry" }
  return { status: "matched", candidates: result.sort((left, right) => left.distanceKm - right.distanceKm || left.routeName.localeCompare(right.routeName, "ja")) }
}

function resolveDayRouteEndpointPlaces(
  leg: RouteLeg,
  placesById: Map<string, Place>,
  activitiesById: Map<string, Activity>,
) {
  if (leg.segments.length !== 1) return null
  const segment = leg.segments[0]
  const linkedPlace = (activity: Activity | undefined, side: "origin" | "destination") => {
    if (!activity || activity.status === "skipped") return undefined
    const placeId = side === "origin" ? activity.transport?.toPlaceId ?? activity.placeId : activity.transport?.fromPlaceId ?? activity.placeId
    return placesById.get(placeId ?? "")
  }
  const origin = placesById.get(segment.fromPlaceId ?? "") ?? linkedPlace(activitiesById.get(leg.fromActivityId), "origin")
  const destination = placesById.get(segment.toPlaceId ?? "") ?? linkedPlace(activitiesById.get(leg.toActivityId), "destination")
  return origin && destination ? { origin, destination } : null
}

export function mlitStationEndpointName(value: string | null | undefined) {
  return value?.split(/[·•|]/u, 1)[0]?.trim() || null
}

export function mlitStationPlaceId(placeId: string | null, stationName: string | null | undefined, places: Place[]) {
  if (!stationName) return placeId
  if (!placeId) return null
  const place = places.find((item) => item.id === placeId)
  const endpointName = mlitStationEndpointName(stationName) ?? stationName
  return place && normalizeMlitStationName(place.localName ?? place.name) === normalizeMlitStationName(endpointName) ? placeId : null
}

function segmentEndpointNamePairs(
  segment: Segment,
  fallback: { origin?: Place; destination?: Place } | undefined,
  placesById: Map<string, Place>,
) {
  const originPlace = placesById.get(segment.fromPlaceId ?? "")
  const destinationPlace = placesById.get(segment.toPlaceId ?? "")
  const relationStops = segment.routeRelation?.transitStops ?? []
  const stopRange = segment.routeRelation?.journeyStopRange
  const rangeOrigin = stopRange ? relationStops.find((stop) => stop.id === stopRange.fromStopId) : undefined
  const rangeDestination = stopRange ? relationStops.find((stop) => stop.id === stopRange.toStopId) : undefined
  const segmentStops = (segment.transitStops ?? []).slice().sort((left, right) => left.sequence - right.sequence)
  const journeyOrigin = rangeOrigin ?? (segmentStops.length > 1 ? segmentStops[0] : undefined)
  const journeyDestination = rangeDestination ?? (segmentStops.length > 1 ? segmentStops.at(-1) : undefined)
  const stationName = (stop: typeof rangeOrigin) => stop?.localName || stop?.name || null
  const explicitOrigin = mlitStationEndpointName(segment.boardAt)
  const explicitDestination = mlitStationEndpointName(segment.exitAt)
  const journeyOriginName = stationName(journeyOrigin)
  const journeyDestinationName = stationName(journeyDestination)
  const placeOrigin = (originPlace ?? fallback?.origin)?.localName ?? (originPlace ?? fallback?.origin)?.name ?? null
  const placeDestination = (destinationPlace ?? fallback?.destination)?.localName ?? (destinationPlace ?? fallback?.destination)?.name ?? null
  const candidates: Array<[string | null, string | null]> = [
    [explicitOrigin, explicitDestination],
    [explicitOrigin, journeyDestinationName],
    [journeyOriginName, explicitDestination],
    [journeyOriginName, journeyDestinationName],
    [explicitOrigin, placeDestination],
    [placeOrigin, explicitDestination],
    [journeyOriginName, placeDestination],
    [placeOrigin, journeyDestinationName],
    [placeOrigin, placeDestination],
  ]
  const seen = new Set<string>()
  return candidates.flatMap(([originName, destinationName]) => {
    if (!originName || !destinationName) return []
    const key = `${normalizeMlitStationName(originName)}:${normalizeMlitStationName(destinationName)}`
    if (seen.has(key)) return []
    seen.add(key)
    return [{ originName, destinationName }]
  })
}

export function mlitRailSegmentEndpointNamePairs(
  segment: Segment,
  places: Place[],
  fallback?: { origin?: Place; destination?: Place },
) {
  return segmentEndpointNamePairs(segment, fallback, new Map(places.map((place) => [place.id, place])))
}

export function mlitRailCandidateMatchesSegmentEndpoints(
  candidate: Pick<MlitRailRouteCandidate, "originName" | "destinationName">,
  segment: Segment,
  places: Place[],
  fallback?: { origin?: Place; destination?: Place },
) {
  return mlitRailSegmentEndpointNamePairs(segment, places, fallback)
    .some((pair) => normalizeMlitStationName(pair.originName) === normalizeMlitStationName(candidate.originName)
      && normalizeMlitStationName(pair.destinationName) === normalizeMlitStationName(candidate.destinationName))
}

function matchedMlitSegmentEndpoints(
  network: MlitRailNetwork,
  segment: Segment,
  fallback: { origin?: Place; destination?: Place } | undefined,
  placesById: Map<string, Place>,
  mode: Segment["mode"],
) {
  for (const pair of segmentEndpointNamePairs(segment, fallback, placesById)) {
    const match = findMlitRailRouteCandidates(network, pair.originName, pair.destinationName, mode)
    if (match.status === "matched") return { ...pair, candidates: match.candidates }
  }
  return null
}

export function resolveMlitRailRouteEndpointPlaces(day: Pick<DayPlan, "activities">, leg: RouteLeg, places: Place[]) {
  return resolveDayRouteEndpointPlaces(leg, new Map(places.map((place) => [place.id, place])), new Map(day.activities.map((activity) => [activity.id, activity])))
}

export function findMlitRailDayRouteCandidates(network: MlitRailNetwork, day: Pick<DayPlan, "activities" | "legs">, places: Place[]): MlitRailDayRouteCandidate[] {
  const placesById = new Map(places.map((place) => [place.id, place]))
  const activitiesById = new Map(day.activities.map((activity) => [activity.id, activity]))
  const legMatches = day.legs.flatMap((leg) => {
    const fallbackEndpoints = leg.segments.length === 1 ? resolveDayRouteEndpointPlaces(leg, placesById, activitiesById) ?? undefined : undefined
    return leg.segments.flatMap((segment) => {
      const mode = segment.mode === "unknown" ? leg.mode : segment.mode
      if (mode !== "rail" && mode !== "metro") return []
      const match = matchedMlitSegmentEndpoints(network, segment, fallbackEndpoints, placesById, mode)
      if (!match) return []
      const target = leg.segments.length === 1
        ? { kind: "leg" as const, legId: leg.id }
        : { kind: "leg-segment" as const, legId: leg.id, segmentId: segment.id }
      return match.candidates.map((candidate) => ({ legId: leg.id, legLabel: leg.label, target, originName: match.originName, destinationName: match.destinationName, candidate }))
    })
  })
  const activityMatches = day.activities.flatMap((activity) => {
    if (activity.status === "skipped" || (activity.kind !== "transport" && !activity.transport)) return []
    return (activity.segments ?? []).flatMap((segment) => {
      if (segment.mode !== "rail" && segment.mode !== "metro") return []
      const fallbackEndpoints = {
        origin: placesById.get(activity.transport?.fromPlaceId ?? "") ?? undefined,
        destination: placesById.get(activity.transport?.toPlaceId ?? "") ?? undefined,
      }
      const match = matchedMlitSegmentEndpoints(network, segment, fallbackEndpoints, placesById, segment.mode)
      if (!match) return []
      const workId = `activity-segment:${activity.id}:${segment.id}`
      return match.candidates.map((candidate) => ({
        legId: workId,
        legLabel: activity.title,
        target: { kind: "activity-segment" as const, activityId: activity.id, segmentId: segment.id },
        originName: match.originName,
        destinationName: match.destinationName,
        candidate,
      }))
    })
  })
  return [...legMatches, ...activityMatches]
}

export async function loadMlitHokkaidoRailNetwork(): Promise<MlitRailNetwork> {
  const url = new URL(`${import.meta.env.BASE_URL}data/mlit-hokkaido-rail.json`, window.location.origin)
  const response = await fetch(url)
  if (!response.ok) throw new Error("The local Hokkaido MLIT rail reference file could not be loaded.")
  const data = await response.json() as MlitRailNetwork
  if (data.archiveSha256 !== "aaf76af133b2e771e538fabc4646d2e443dc1d5a67b221382a28d744e706cc9f" || data.license !== "CC BY 4.0" || data.attribution !== MLIT_RAIL_ATTRIBUTION || data.regionBoundary?.archiveSha256 !== "075eaa5ddd53689a4d2efb647fb85a8aed44d9a364d574402cb9208470254dc9" || data.regionBoundary.sourceUrl !== "https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N03-2026.html" || data.regionBoundary.license !== "CC BY 4.0" || !Array.isArray(data.sections) || !Array.isArray(data.stations)) {
    throw new Error("The MLIT rail reference file failed its source and license checks.")
  }
  return data
}
