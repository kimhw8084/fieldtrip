import type { Place } from "./model"

export type PlaceCoordinate = [longitude: number, latitude: number]

export interface PlaceResolutionCandidate {
  osmType: "node" | "way" | "relation"
  osmId: number
  coordinate: PlaceCoordinate
  displayName: string
  category: string | null
  type: string | null
  sourceUrl: string
}

function validCoordinate(coordinate: PlaceCoordinate) {
  return Number.isFinite(coordinate[0]) && Number.isFinite(coordinate[1])
    && coordinate[0] >= -180 && coordinate[0] <= 180
    && coordinate[1] >= -90 && coordinate[1] <= 90
}

export function placeResolverSearchUrl(endpointValue: string, query: string, language = "en"): string {
  const endpointText = endpointValue.trim()
  if (!endpointText) throw new Error("Configure a place resolver you trust first.")
  let endpoint: URL
  try { endpoint = new URL(endpointText) }
  catch { throw new Error("Enter a complete HTTPS place resolver URL.") }
  const localhost = ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname)
  if (endpoint.protocol !== "https:" && !(endpoint.protocol === "http:" && localhost)) throw new Error("Use HTTPS, or HTTP on this device for a local place resolver.")
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new Error("Place resolver URLs cannot include credentials, query parameters, or fragments.")
  const normalizedQuery = query.trim().replace(/\s+/gu, " ").slice(0, 500)
  if (!normalizedQuery) throw new Error("This stop needs a name or address before it can be resolved.")
  endpoint.pathname = `${endpoint.pathname.replace(/\/+$/, "").replace(/\/search$/i, "")}/search`
  endpoint.searchParams.set("q", normalizedQuery)
  endpoint.searchParams.set("format", "jsonv2")
  endpoint.searchParams.set("limit", "5")
  endpoint.searchParams.set("addressdetails", "0")
  endpoint.searchParams.set("accept-language", language.slice(0, 40))
  return endpoint.toString()
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null
}

export function parsePlaceResolutionCandidates(value: unknown): PlaceResolutionCandidate[] {
  if (!Array.isArray(value) || value.length > 20) throw new Error("The place resolver returned an invalid result list.")
  const candidates: PlaceResolutionCandidate[] = []
  for (const item of value) {
    const entry = record(item)
    if (!entry || !(entry.osm_type === "node" || entry.osm_type === "way" || entry.osm_type === "relation")) continue
    const osmId = typeof entry.osm_id === "number" ? entry.osm_id : Number(entry.osm_id)
    const longitude = typeof entry.lon === "number" ? entry.lon : Number(entry.lon)
    const latitude = typeof entry.lat === "number" ? entry.lat : Number(entry.lat)
    const displayName = typeof entry.display_name === "string" ? entry.display_name.trim().slice(0, 500) : ""
    if (!Number.isSafeInteger(osmId) || osmId < 1 || !displayName) continue
    const coordinate: PlaceCoordinate = [longitude, latitude]
    if (!validCoordinate(coordinate)) continue
    candidates.push({
      osmType: entry.osm_type,
      osmId,
      coordinate,
      displayName,
      category: typeof entry.category === "string" ? entry.category.slice(0, 120) : null,
      type: typeof entry.type === "string" ? entry.type.slice(0, 120) : null,
      sourceUrl: `https://www.openstreetmap.org/${entry.osm_type}/${osmId}`,
    })
  }
  return candidates
}

export async function findPlaceResolutionCandidates(
  endpoint: string,
  place: Pick<Place, "name" | "localName" | "address">,
  language: string,
  fetcher: typeof fetch = fetch,
): Promise<PlaceResolutionCandidate[]> {
  const query = [place.name, place.localName, place.address].filter((value): value is string => Boolean(value?.trim())).join(" ").slice(0, 500)
  const response = await fetcher(placeResolverSearchUrl(endpoint, query, language), { headers: { accept: "application/json" } })
  if (!response.ok) throw new Error(`Place resolver returned HTTP ${response.status}.`)
  let body: unknown
  try { body = await response.json() }
  catch { throw new Error("Place resolver returned unreadable results.") }
  return parsePlaceResolutionCandidates(body)
}

export function applyPlaceCoordinateCandidate(place: Place, candidate: PlaceResolutionCandidate, observedAt = new Date().toISOString()): Place {
  if (place.coordinate) throw new Error("This place already has coordinates. Existing coordinates are protected.")
  if (!validCoordinate(candidate.coordinate)) throw new Error("The selected place candidate has invalid coordinates.")
  if (candidate.sourceUrl !== `https://www.openstreetmap.org/${candidate.osmType}/${candidate.osmId}`) throw new Error("The selected place candidate has invalid source identity.")
  const evidenceId = `coordinate:osm:${candidate.osmType}:${candidate.osmId}`
  const alreadyRecorded = place.evidence.some((item) => item.id === evidenceId)
  if (alreadyRecorded) throw new Error("This source coordinate is already recorded for the place.")
  return {
    ...structuredClone(place),
    coordinate: [...candidate.coordinate],
    coordinateKind: "representative_point",
    evidence: [...place.evidence, {
      id: evidenceId,
      field: "coordinate",
      sourceUrl: candidate.sourceUrl,
      sourceName: "OpenStreetMap place resolution candidate",
      observedAt,
      validUntil: null,
      status: "unverified",
      note: `Selected place match: ${candidate.displayName}. Representative point only; this does not confirm a venue entrance, stroller route, or current access.`,
    }],
  }
}
