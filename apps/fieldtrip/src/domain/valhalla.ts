import type { Segment } from "./model"

export type ValhallaTravelModel =
  "pedestrian" | "auto" | "bicycle" | "multimodal"
export type RouteCoordinate = [longitude: number, latitude: number]
export const MAX_ROUTE_ENDPOINT_SNAP_METERS = 120

export interface ValhallaRouteReference {
  geometry: RouteCoordinate[]
  durationMinutes: number | null
  distanceKm: number | null
  endpointSnapMeters: { from: number; to: number }
  endpointUrl: string
  model: ValhallaTravelModel
  sourceName?: string
}

export function attachValhallaGeometryReference(
  segment: Segment,
  result: ValhallaRouteReference,
  endpoints: { fromPlaceId: string; toPlaceId: string }
): Segment {
  return {
    ...segment,
    fromPlaceId: segment.fromPlaceId ?? endpoints.fromPlaceId,
    toPlaceId: segment.toPlaceId ?? endpoints.toPlaceId,
    geometry: result.geometry,
    geometryQuality: "reference",
    geometryDirection: "forward",
    geometrySourceUrl: result.endpointUrl,
    geometrySourceName: result.sourceName ?? "Valhalla route engine",
    geometrySourceModel: result.model,
    geometryDistanceKm: result.distanceKm,
    geometryDurationMinutes: result.durationMinutes,
    geometryEndpointSnapMeters: result.endpointSnapMeters,
    note: segment.note,
  }
}

export function valhallaRouteUrl(value: string): string {
  const input = value.trim()
  if (!input) throw new Error("Enter a Valhalla endpoint first.")

  let endpoint: URL
  try {
    endpoint = new URL(input)
  } catch {
    throw new Error("Enter a complete HTTPS Valhalla endpoint URL.")
  }

  const localHost = ["localhost", "127.0.0.1", "[::1]"].includes(
    endpoint.hostname
  )
  if (
    endpoint.protocol !== "https:" &&
    !(endpoint.protocol === "http:" && localHost)
  ) {
    throw new Error(
      "Use HTTPS, or HTTP on this device for a local Valhalla server."
    )
  }
  if (
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash
  ) {
    throw new Error(
      "Endpoint URLs cannot include credentials, query parameters, or fragments."
    )
  }

  const path = endpoint.pathname.replace(/\/+$/, "")
  endpoint.pathname = path.endsWith("/route") ? path : `${path}/route`
  return endpoint.toString()
}

export function osrmFootRouteUrl(value: string): string {
  const input = value.trim()
  if (!input) throw new Error("Enter an OSRM foot endpoint first.")
  let endpoint: URL
  try { endpoint = new URL(input) }
  catch { throw new Error("Enter a complete HTTPS OSRM endpoint URL.") }
  const localHost = ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname)
  if (endpoint.protocol !== "https:" && !(endpoint.protocol === "http:" && localHost)) {
    throw new Error("Use HTTPS, or HTTP on this device for a local OSRM server.")
  }
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error("Endpoint URLs cannot include credentials, query parameters, or fragments.")
  }
  const path = endpoint.pathname.replace(/\/+$/, "")
  if (!/\/route\/v1\/foot$/i.test(path)) throw new Error("OSRM endpoint must end with /route/v1/foot.")
  endpoint.pathname = path
  return endpoint.toString()
}

export function routeProviderUrl(value: string): string {
  return /\/route\/v1\/foot\/?$/i.test(new URL(value.trim()).pathname)
    ? osrmFootRouteUrl(value)
    : valhallaRouteUrl(value)
}

function distanceMetersBetween([longitude1, latitude1]: RouteCoordinate, [longitude2, latitude2]: RouteCoordinate) {
  const radians = Math.PI / 180
  const latitudeDelta = (latitude2 - latitude1) * radians
  const longitudeDelta = (longitude2 - longitude1) * radians
  const latitude1Radians = latitude1 * radians
  const latitude2Radians = latitude2 * radians
  const haversine = Math.min(1, Math.max(0,
    Math.sin(latitudeDelta / 2) ** 2
      + Math.cos(latitude1Radians) * Math.cos(latitude2Radians) * Math.sin(longitudeDelta / 2) ** 2,
  ))
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine))
}

export async function requestOsrmFootRouteReference(
  endpoint: string,
  from: RouteCoordinate,
  to: RouteCoordinate,
  fetcher: typeof fetch = fetch,
): Promise<ValhallaRouteReference> {
  if (!validCoordinate(from) || !validCoordinate(to)) throw new Error("Both route endpoints need valid coordinates.")
  const endpointUrl = osrmFootRouteUrl(endpoint)
  const requestUrl = new URL(`${endpointUrl}/${from.join(",")};${to.join(",")}`)
  requestUrl.searchParams.set("overview", "full")
  requestUrl.searchParams.set("geometries", "geojson")
  requestUrl.searchParams.set("steps", "false")
  requestUrl.searchParams.set("alternatives", "false")
  const response = await fetcher(requestUrl, { headers: { accept: "application/json" } })
  if (!response.ok) throw new Error(`OSRM returned HTTP ${response.status}.`)
  let body: unknown
  try { body = await response.json() }
  catch { throw new Error("OSRM returned an unreadable response.") }
  const payload = body && typeof body === "object" ? body as Record<string, unknown> : null
  const routes = payload?.routes
  const route = Array.isArray(routes) ? routes[0] as Record<string, unknown> | undefined : undefined
  const geometryValue = route?.geometry
  const geometryObject = geometryValue && typeof geometryValue === "object" ? geometryValue as Record<string, unknown> : null
  const rawCoordinates = geometryObject?.coordinates
  if (payload?.code !== "Ok" || !Array.isArray(rawCoordinates) || rawCoordinates.length < 2 || rawCoordinates.length > 50_000) {
    throw new Error(typeof payload?.message === "string" ? `OSRM could not route these stops: ${payload.message}` : "OSRM did not return a usable route line.")
  }
  const geometry: RouteCoordinate[] = rawCoordinates.map((point) => {
    if (!Array.isArray(point) || point.length < 2 || typeof point[0] !== "number" || typeof point[1] !== "number") throw new Error("OSRM returned invalid route coordinates.")
    const coordinate: RouteCoordinate = [point[0], point[1]]
    if (!validCoordinate(coordinate)) throw new Error("OSRM returned coordinates outside the map.")
    return coordinate
  })
  const waypoints = payload?.waypoints
  const snappedDistances = Array.isArray(waypoints) ? waypoints.map((waypoint) => waypoint && typeof waypoint === "object" ? (waypoint as Record<string, unknown>).distance : null) : []
  if (snappedDistances.length !== 2 || snappedDistances.some((distance) => typeof distance !== "number" || !Number.isFinite(distance) || distance < 0)) {
    throw new Error("OSRM did not report both snapped endpoint distances.")
  }
  const endpointSnapMeters = { from: snappedDistances[0] as number, to: snappedDistances[1] as number }
  if (Object.values(endpointSnapMeters).some((meters) => meters > MAX_ROUTE_ENDPOINT_SNAP_METERS)) {
    throw new Error(`OSRM route endpoint is more than ${MAX_ROUTE_ENDPOINT_SNAP_METERS} m from the requested place; no geometry was saved.`)
  }
  const distance = route?.distance
  const duration = route?.duration
  return {
    geometry,
    durationMinutes: typeof duration === "number" && Number.isFinite(duration) && duration >= 0 ? duration / 60 : null,
    distanceKm: typeof distance === "number" && Number.isFinite(distance) && distance >= 0 ? distance / 1000 : null,
    endpointUrl,
    model: "pedestrian",
    sourceName: "OSRM foot routing engine",
    endpointSnapMeters,
  }
}

export async function requestRouteReference(
  endpoint: string,
  from: RouteCoordinate,
  to: RouteCoordinate,
  model: ValhallaTravelModel,
  fetcher: typeof fetch = fetch,
): Promise<ValhallaRouteReference> {
  let parsed: URL
  try { parsed = new URL(endpoint.trim()) }
  catch { throw new Error("Enter a complete HTTPS route endpoint URL.") }
  if (/\/route\/v1\/foot\/?$/i.test(parsed.pathname)) {
    if (model !== "pedestrian") throw new Error("The configured OSRM endpoint only supports walking routes.")
    return requestOsrmFootRouteReference(endpoint, from, to, fetcher)
  }
  return requestValhallaRouteReference(endpoint, from, to, model, fetcher)
}

export function decodeValhallaPolyline6(encoded: string): RouteCoordinate[] {
  if (encoded.length > 1_000_000)
    throw new Error("The route response is too large.")

  let index = 0
  let latitude = 0
  let longitude = 0
  const coordinates: RouteCoordinate[] = []

  const readDelta = () => {
    let result = 0
    let shift = 0
    let byte: number
    do {
      if (index >= encoded.length || shift > 30)
        throw new Error("The route response has an invalid shape.")
      byte = encoded.charCodeAt(index++) - 63
      if (byte < 0 || byte > 63)
        throw new Error("The route response has an invalid shape.")
      result |= (byte & 0x1f) << shift
      shift += 5
    } while (byte >= 0x20)
    return result & 1 ? ~(result >> 1) : result >> 1
  }

  while (index < encoded.length) {
    latitude += readDelta()
    longitude += readDelta()
    const lat = latitude / 1_000_000
    const lon = longitude / 1_000_000
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180)
      throw new Error("The route response has coordinates outside the map.")
    coordinates.push([lon, lat])
    if (coordinates.length > 50_000)
      throw new Error("The route response contains too many points.")
  }

  if (coordinates.length < 2)
    throw new Error("The route response does not contain a usable line.")
  return coordinates
}

function validCoordinate([longitude, latitude]: RouteCoordinate) {
  return (
    Number.isFinite(longitude) &&
    Number.isFinite(latitude) &&
    longitude >= -180 &&
    longitude <= 180 &&
    latitude >= -90 &&
    latitude <= 90
  )
}

export async function requestValhallaRouteReference(
  endpoint: string,
  from: RouteCoordinate,
  to: RouteCoordinate,
  model: ValhallaTravelModel,
  fetcher: typeof fetch = fetch
): Promise<ValhallaRouteReference> {
  if (!validCoordinate(from) || !validCoordinate(to))
    throw new Error("Both route endpoints need valid coordinates.")
  const endpointUrl = valhallaRouteUrl(endpoint)
  const publicDemo = /(^|\.)valhalla(?:\d+)?\.openstreetmap\.de$/i.test(new URL(endpointUrl).hostname)
  const response = await fetcher(endpointUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(publicDemo ? { "X-Client-Id": "fieldtrip-family-travel-os.kimhw8084.chatgpt.site" } : {}),
    },
    body: JSON.stringify({
      locations: [from, to].map(([lon, lat]) => ({ lon, lat })),
      costing: model,
      units: "kilometers",
      directions_type: "none",
    }),
  })
  if (!response.ok)
    throw new Error(`Valhalla returned HTTP ${response.status}.`)

  let body: unknown
  try {
    body = await response.json()
  } catch {
    throw new Error("Valhalla returned an unreadable response.")
  }

  const trip =
    body && typeof body === "object" && "trip" in body ? body.trip : null
  const legs =
    trip && typeof trip === "object" && "legs" in trip ? trip.legs : null
  const firstLeg = Array.isArray(legs) ? legs[0] : null
  const shape =
    firstLeg && typeof firstLeg === "object" && "shape" in firstLeg
      ? firstLeg.shape
      : null
  if (typeof shape !== "string")
    throw new Error("Valhalla did not return a route shape.")

  const summary =
    firstLeg && typeof firstLeg === "object" && "summary" in firstLeg
      ? firstLeg.summary
      : null
  const durationSeconds =
    summary && typeof summary === "object" && "time" in summary
      ? summary.time
      : null
  const distanceKm =
    summary && typeof summary === "object" && "length" in summary
      ? summary.length
      : null
  const geometry = decodeValhallaPolyline6(shape)
  const endpointSnapMeters = {
    from: distanceMetersBetween(from, geometry[0]),
    to: distanceMetersBetween(to, geometry[geometry.length - 1]),
  }
  if (Object.values(endpointSnapMeters).some((meters) => meters > MAX_ROUTE_ENDPOINT_SNAP_METERS)) {
    throw new Error(`Valhalla route endpoint is more than ${MAX_ROUTE_ENDPOINT_SNAP_METERS} m from the requested place; no geometry was saved.`)
  }

  return {
    geometry,
    durationMinutes:
      typeof durationSeconds === "number" &&
      Number.isFinite(durationSeconds) &&
      durationSeconds >= 0
        ? durationSeconds / 60
        : null,
    distanceKm:
      typeof distanceKm === "number" &&
      Number.isFinite(distanceKm) &&
      distanceKm >= 0
        ? distanceKm
        : null,
    endpointUrl,
    model,
    endpointSnapMeters,
  }
}
