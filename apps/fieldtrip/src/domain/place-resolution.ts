import type { Place } from "./model"
import { sha256 } from "@noble/hashes/sha2.js"
import { extractSourceAddress, isSourceAddressField } from "./source-normalization"

export type PlaceCoordinate = [longitude: number, latitude: number]
type PlaceResolutionGeometryType = "Point" | "MultiPoint" | "LineString" | "MultiLineString" | "Polygon" | "MultiPolygon"

export interface PlaceResolutionCandidate {
  sourceKind: "openstreetmap" | "local_reference"
  osmType?: "node" | "way" | "relation"
  osmId?: number
  coordinate: PlaceCoordinate
  displayName: string
  address?: string
  category: string | null
  type: string | null
  sourceUrl: string | null
  sourceNote?: string
  sourceName?: string | null
  referenceGeometryType?: PlaceResolutionGeometryType
  matchedNames?: string[]
  referenceFile?: string
  referenceSha256?: string
  referenceFeatureId?: string
}

export type PlaceResolutionMatch = "strong" | "possible" | "weak"
export interface PlaceResolutionJob {
  key: string
  placeIds: string[]
  place: Pick<Place, "id" | "name" | "localName" | "address"> & { aliases: string[] }
  queries: string[]
  geographicBias: PlaceCoordinate | null
}

export interface CachedPlaceResolution {
  fetchedAt: number
  candidates: PlaceResolutionCandidate[]
}

export const placeResolutionCacheTtlMs = 30 * 24 * 60 * 60 * 1000

function validCoordinate(coordinate: PlaceCoordinate) {
  return Number.isFinite(coordinate[0]) && Number.isFinite(coordinate[1])
    && coordinate[0] >= -180 && coordinate[0] <= 180
    && coordinate[1] >= -90 && coordinate[1] <= 90
}

export function placeResolverSearchUrl(endpointValue: string, query: string, language = "en", geographicBias: PlaceCoordinate | null = null): string {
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
  if (geographicBias && validCoordinate(geographicBias)) {
    const [longitude, latitude] = geographicBias
    const span = 0.25
    endpoint.searchParams.set("viewbox", `${longitude - span},${latitude + span},${longitude + span},${latitude - span}`)
  }
  return endpoint.toString()
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null
}

/** Imported placeholder lodging remains a planning choice until a scenario selects it. */
export function isUnselectedLodgingPlace(place: Pick<Place, "legacySource">): boolean {
  const legacy = record(place.legacySource)
  const source = record(legacy?.source)
  const status = typeof legacy?.coordinateStatus === "string"
    ? legacy.coordinateStatus
    : typeof source?.coordinate_status === "string" ? source.coordinate_status : ""
  return status.trim().toLowerCase() === "hotel_unselected"
}

function parseCoordinateComponent(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null
  if (typeof value !== "string" || !value.trim() || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

export function parsePlaceResolutionCandidates(value: unknown): PlaceResolutionCandidate[] {
  if (!Array.isArray(value) || value.length > 20) throw new Error("The place resolver returned an invalid result list.")
  const candidates: PlaceResolutionCandidate[] = []
  for (const item of value) {
    const entry = record(item)
    if (!entry || !(entry.osm_type === "node" || entry.osm_type === "way" || entry.osm_type === "relation")) continue
    const osmId = typeof entry.osm_id === "number" ? entry.osm_id : Number(entry.osm_id)
    const longitude = parseCoordinateComponent(entry.lon)
    const latitude = parseCoordinateComponent(entry.lat)
    const displayName = typeof entry.display_name === "string" ? entry.display_name.trim().slice(0, 500) : ""
    if (!Number.isSafeInteger(osmId) || osmId < 1 || !displayName) continue
    if (longitude === null || latitude === null) continue
    const coordinate: PlaceCoordinate = [longitude, latitude]
    if (!validCoordinate(coordinate)) continue
    candidates.push({
      sourceKind: "openstreetmap",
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
  options: { geographicBias?: PlaceCoordinate | null; signal?: AbortSignal } = {},
): Promise<PlaceResolutionCandidate[]> {
  const query = [place.name, place.localName, place.address].filter((value): value is string => Boolean(value?.trim())).join(" ").slice(0, 500)
  return findPlaceResolutionCandidatesForQuery(endpoint, query, language, fetcher, options)
}

export async function findPlaceResolutionCandidatesForQuery(
  endpoint: string,
  query: string,
  language: string,
  fetcher: typeof fetch = fetch,
  options: { geographicBias?: PlaceCoordinate | null; signal?: AbortSignal } = {},
): Promise<PlaceResolutionCandidate[]> {
  const response = await fetcher(placeResolverSearchUrl(endpoint, query, language, options.geographicBias), {
    headers: { accept: "application/json" },
    signal: options.signal,
  })
  if (!response.ok) throw new Error(`Place resolver returned HTTP ${response.status}.`)
  let body: unknown
  try { body = await response.json() }
  catch { throw new Error("Place resolver returned unreadable results.") }
  return parsePlaceResolutionCandidates(body)
}

export function placeResolutionCandidateIdentity(candidate: PlaceResolutionCandidate): string {
  if (candidate.sourceKind === "local_reference") {
    const osmReference = parseOsmReferenceFeatureId(candidate.referenceFeatureId)
    if (osmReference) return `osm-reference:${osmReference.type}:${osmReference.id}:${candidate.coordinate[0]},${candidate.coordinate[1]}`
    return `reference:${candidate.referenceSha256 ?? ""}:${candidate.referenceFile ?? ""}:${candidate.referenceFeatureId ?? ""}`
  }
  return `osm:${candidate.osmType ?? ""}:${candidate.osmId ?? ""}`
}

function parseOsmReferenceFeatureId(value: string | undefined): { type: "node" | "way" | "relation"; id: string } | null {
  if (!value) return null
  const match = /^(?:([nwr])(\d+)|(node|way|relation)[/:](\d+))$/i.exec(value.trim())
  if (!match) return null
  const rawType = match[1]?.toLowerCase() ?? match[3]?.toLowerCase()
  const type = rawType === "n" ? "node" : rawType === "w" ? "way" : rawType === "r" ? "relation" : rawType
  if (type !== "node" && type !== "way" && type !== "relation") return null
  return { type, id: match[2] ?? match[4] }
}

function parseOsmReferenceProperties(properties: Record<string, unknown>): { type: "node" | "way" | "relation"; id: string } | null {
  const rawType = properties["@osm_type"] ?? properties.osm_type
  const rawId = properties["@id"] ?? properties.osm_id
  if (rawType !== "node" && rawType !== "way" && rawType !== "relation") return null
  const id = typeof rawId === "number" ? rawId : typeof rawId === "string" && /^\d+$/u.test(rawId) ? Number(rawId) : NaN
  return Number.isSafeInteger(id) && id > 0 ? { type: rawType, id: String(id) } : null
}

type PlaceResolutionReferenceFile = {
  file: string
  sha256: string
  payload: unknown
  mimeType?: string
}

function featureNames(properties: Record<string, unknown>): string[] {
  const aliases = new Set<string>()
  const aliasField = /^(?:name|local_name|localized_name|title|label|aliases?|alt_name|official_name|alternative_names?|search_aliases|map_query|short_name|old_name|loc_name|int_name|reg_name)$/i
  const localizedAliasField = /^(?:name|alt_name|official_name|short_name|old_name|loc_name|int_name|reg_name)(?::|_)[a-z]{2,3}(?:[-_][a-z0-9]+)*$/i
  for (const [key, raw] of Object.entries(properties)) {
    if (!aliasField.test(key) && !localizedAliasField.test(key) && !isSourceAddressField(key)) continue
    for (const value of Array.isArray(raw) ? raw : [raw]) {
      if (typeof value === "string" && value.trim() && value.trim().length <= 500) aliases.add(value.trim())
    }
  }
  return [...aliases]
}

function safeReferenceUrl(properties: Record<string, unknown>): string | null {
  const sourceField = /^(?:coordinate_source_url|source_url|source_urls|coordinate_source|source|source_reference)$/i
  for (const [key, raw] of Object.entries(properties)) {
    if (!sourceField.test(key)) continue
    for (const value of Array.isArray(raw) ? raw : [raw]) {
      if (typeof value !== "string") continue
      try {
        const source = new URL(value.trim())
        if (source.protocol === "https:" && !source.username && !source.password) return source.href.slice(0, 2048)
      } catch { /* File provenance remains available when a source URL is absent. */ }
    }
  }
  return null
}

function referenceNote(properties: Record<string, unknown>): string | undefined {
  for (const key of ["source_note", "coordinate_note", "quality_note", "provenance_note"]) {
    const value = properties[key]
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, 1000)
  }
  return undefined
}

function geoJsonCoordinate(value: unknown): PlaceCoordinate | null {
  if (!Array.isArray(value) || value.length < 2) return null
  const [longitude, latitude] = value
  if (typeof longitude !== "number" || !Number.isFinite(longitude) || longitude < -180 || longitude > 180
    || typeof latitude !== "number" || !Number.isFinite(latitude) || latitude < -90 || latitude > 90) return null
  return [longitude, latitude]
}

function distanceSquared(left: PlaceCoordinate, right: PlaceCoordinate) {
  const latitudeScale = Math.cos(((left[1] + right[1]) / 2) * Math.PI / 180)
  return ((left[0] - right[0]) * latitudeScale) ** 2 + (left[1] - right[1]) ** 2
}

function lineRepresentative(value: unknown): PlaceCoordinate | null {
  if (!Array.isArray(value) || value.length < 2 || value.length > 100_000) return null
  const coordinates = value.map(geoJsonCoordinate)
  if (coordinates.some((coordinate) => !coordinate)) return null
  const line = coordinates as PlaceCoordinate[]
  const lengths = line.slice(1).map((coordinate, index) => distanceSquared(line[index], coordinate))
  const totalLength = lengths.reduce((sum, length) => sum + length, 0)
  if (totalLength <= 0) return line[Math.floor(line.length / 2)]
  let target = totalLength / 2
  for (let index = 0; index < lengths.length; index += 1) {
    const length = lengths[index]
    if (target <= length) {
      const ratio = length > 0 ? target / length : 0
      return [
        line[index][0] + (line[index + 1][0] - line[index][0]) * ratio,
        line[index][1] + (line[index + 1][1] - line[index][1]) * ratio,
      ]
    }
    target -= length
  }
  return line.at(-1) ?? null
}

function ringCentroid(ring: unknown): { coordinate: PlaceCoordinate; area: number } | null {
  if (!Array.isArray(ring) || ring.length < 4 || ring.length > 100_000) return null
  const coordinates = ring.map(geoJsonCoordinate)
  if (coordinates.some((coordinate) => !coordinate)) return null
  const points = coordinates as PlaceCoordinate[]
  let twiceArea = 0
  let longitudeTotal = 0
  let latitudeTotal = 0
  for (let index = 0; index < points.length - 1; index += 1) {
    const [x1, y1] = points[index]
    const [x2, y2] = points[index + 1]
    const cross = x1 * y2 - x2 * y1
    twiceArea += cross
    longitudeTotal += (x1 + x2) * cross
    latitudeTotal += (y1 + y2) * cross
  }
  if (Math.abs(twiceArea) < Number.EPSILON) return null
  return {
    coordinate: [longitudeTotal / (3 * twiceArea), latitudeTotal / (3 * twiceArea)],
    area: Math.abs(twiceArea / 2),
  }
}

function pointInRing(point: PlaceCoordinate, ring: PlaceCoordinate[]) {
  let inside = false
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
    const [longitude, latitude] = ring[index]
    const [previousLongitude, previousLatitude] = ring[previous]
    const crosses = (latitude > point[1]) !== (previousLatitude > point[1])
      && point[0] < ((previousLongitude - longitude) * (point[1] - latitude)) / (previousLatitude - latitude) + longitude
    if (crosses) inside = !inside
  }
  return inside
}

function polygonRepresentative(value: unknown): { coordinate: PlaceCoordinate; area: number } | null {
  if (!Array.isArray(value) || !value.length || value.length > 10_000) return null
  const outerRing = value[0]
  const centroid = ringCentroid(outerRing)
  const coordinates = Array.isArray(outerRing) ? outerRing.map(geoJsonCoordinate) : []
  if (coordinates.some((coordinate) => !coordinate) || coordinates.length < 4) return null
  const outer = coordinates as PlaceCoordinate[]
  if (centroid) {
    const insideOuter = pointInRing(centroid.coordinate, outer)
    const insideHole = value.slice(1).some((hole) => {
      if (!Array.isArray(hole)) return false
      const points = hole.map(geoJsonCoordinate)
      return points.length >= 4 && points.every((point) => point !== null) && pointInRing(centroid.coordinate, points as PlaceCoordinate[])
    })
    if (insideOuter && !insideHole) return centroid
    const centralVertex = outer.slice(0, -1).reduce((best, current) =>
      distanceSquared(current, centroid.coordinate) < distanceSquared(best, centroid.coordinate) ? current : best,
    outer[0])
    return { coordinate: centralVertex, area: centroid.area }
  }
  return { coordinate: outer[0], area: 0 }
}

function geoJsonFeatureCoordinate(geometry: Record<string, unknown>): PlaceCoordinate | null {
  const coordinates = geometry.coordinates
  if (geometry.type === "Point") return geoJsonCoordinate(coordinates)
  if (geometry.type === "LineString") return lineRepresentative(coordinates)
  if (geometry.type === "MultiPoint") {
    if (!Array.isArray(coordinates) || coordinates.length > 100_000) return null
    const points = coordinates.map(geoJsonCoordinate)
    if (points.some((point) => !point)) return null
    return points[Math.floor(points.length / 2)] ?? null
  }
  if (geometry.type === "MultiLineString") {
    if (!Array.isArray(coordinates) || coordinates.length > 10_000) return null
    return coordinates
      .map((line) => ({ line, coordinate: lineRepresentative(line), length: Array.isArray(line) ? line.length : 0 }))
      .filter((line): line is { line: unknown[]; coordinate: PlaceCoordinate; length: number } => line.coordinate !== null)
      .sort((left, right) => right.length - left.length)[0]?.coordinate ?? null
  }
  if (geometry.type === "Polygon") return polygonRepresentative(coordinates)?.coordinate ?? null
  if (geometry.type === "MultiPolygon") {
    if (!Array.isArray(coordinates) || coordinates.length > 10_000) return null
    return coordinates
      .map((polygon) => polygonRepresentative(polygon))
      .filter((polygon): polygon is { coordinate: PlaceCoordinate; area: number } => polygon !== null)
      .sort((left, right) => right.area - left.area)[0]?.coordinate ?? null
  }
  return null
}

function isPlaceResolutionGeometryType(value: unknown): value is PlaceResolutionGeometryType {
  return value === "Point" || value === "MultiPoint" || value === "LineString"
    || value === "MultiLineString" || value === "Polygon" || value === "MultiPolygon"
}

function geoJsonNamedFeatures(payload: unknown): Record<string, unknown>[] {
  const collection = record(payload)
  if (!collection || (collection.type !== "FeatureCollection" && !Array.isArray(collection.features))) return []
  if (!Array.isArray(collection.features) || collection.features.length > 20_000) return []
  return collection.features.flatMap((value) => {
    const feature = record(value)
    if (!feature || feature.type !== "Feature") return []
    const geometry = record(feature.geometry)
    if (!geometry) return []
    const coordinate = geoJsonFeatureCoordinate(geometry)
    if (!coordinate || !validCoordinate(coordinate)) return []
    return [{ ...feature, properties: record(feature.properties), coordinate, coordinateGeometryType: geometry.type }]
  })
}

/** Indexes source-derived representative points from named geographic features. */
export function buildPlaceResolutionReferenceIndex(
  files: PlaceResolutionReferenceFile[],
  places: Place[],
): Map<string, PlaceResolutionCandidate[]> {
  const result = new Map<string, Map<string, PlaceResolutionCandidate>>()
  const eligiblePlaces = places.filter((place) => !place.coordinate)
  for (const file of files) {
    if (!file.file.toLowerCase().endsWith(".geojson") && file.mimeType !== "application/geo+json") continue
    if (!/^[a-f\d]{64}$/i.test(file.sha256)) continue
    const features = geoJsonNamedFeatures(file.payload)
    for (const [featureIndex, feature] of features.entries()) {
      const properties = record(feature.properties) ?? {}
      const names = featureNames(properties)
      if (!names.length) continue
      const rawFeatureId = feature.id ?? properties.id
      const osmReference = parseOsmReferenceFeatureId(typeof rawFeatureId === "string" || typeof rawFeatureId === "number" ? String(rawFeatureId) : undefined)
        ?? parseOsmReferenceProperties(properties)
      const featureId = String(rawFeatureId ?? (osmReference ? `${osmReference.type}/${osmReference.id}` : featureIndex + 1)).slice(0, 240)
      const categoryTag = ["amenity", "tourism", "shop", "leisure", "historic", "railway", "public_transport", "aeroway", "place", "natural", "building", "highway"]
        .find((key) => typeof properties[key] === "string" && properties[key].trim())
      const osmSourceNote = osmReference
        ? `OpenStreetMap ${osmReference.type} ${osmReference.id}; © OpenStreetMap contributors · ODbL-1.0. Sourced representative point from feature geometry; venue entrance and access are unconfirmed.`
        : null
      const candidate: PlaceResolutionCandidate = {
        sourceKind: "local_reference",
        coordinate: feature.coordinate as PlaceCoordinate,
        displayName: names[0],
        ...(extractSourceAddress(properties) ? { address: extractSourceAddress(properties)! } : {}),
        category: typeof properties.category === "string" ? properties.category.slice(0, 120) : typeof properties.kind === "string" ? properties.kind.slice(0, 120) : categoryTag ? `${categoryTag}=${String(properties[categoryTag])}`.slice(0, 120) : null,
        type: typeof properties.type === "string" ? properties.type.slice(0, 120) : typeof properties["@osm_type"] === "string" ? properties["@osm_type"].slice(0, 120) : null,
        sourceUrl: safeReferenceUrl(properties) ?? (osmReference ? `https://www.openstreetmap.org/${osmReference.type}/${osmReference.id}` : null),
        ...((referenceNote(properties) || osmSourceNote)
          ? { sourceNote: [referenceNote(properties), osmSourceNote].filter(Boolean).join(" ").slice(0, 1000) }
          : {}),
        sourceName: file.file,
        ...(isPlaceResolutionGeometryType(feature.coordinateGeometryType) ? { referenceGeometryType: feature.coordinateGeometryType } : {}),
        matchedNames: names,
        referenceFile: file.file,
        referenceSha256: file.sha256.toLowerCase(),
        referenceFeatureId: osmReference ? `${osmReference.type}/${osmReference.id}` : featureId,
      }
      for (const place of eligiblePlaces) {
        const match = placeResolutionMatch({
          name: place.name,
          localName: place.localName,
          aliases: placeSearchAliases(place),
        }, candidate)
        if (match === "weak") continue
        const candidates = result.get(place.id) ?? new Map<string, PlaceResolutionCandidate>()
        candidates.set(placeResolutionCandidateIdentity(candidate), candidate)
        result.set(place.id, candidates)
      }
    }
  }
  return new Map([...result].map(([placeId, candidates]) => [placeId, [...candidates.values()]]))
}

function normalizeAlias(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "")
}

type PlaceResolutionTarget = Pick<Place, "id" | "name" | "localName" | "address" | "coordinate" | "coordinateKind" | "evidence" | "legacySource">

function placeSearchAliases(place: PlaceResolutionTarget): string[] {
  const aliases = new Set([place.name, place.localName, place.address].filter((value): value is string => Boolean(value?.trim())).map((value) => value.trim()))
  const legacy = record(place.legacySource)
  const source = record(legacy?.source)
  const aliasField = /^(?:map_query|aliases?|alt_name|official_name|alternative_names?|search_aliases|name_[a-z]{2,3}(?:-[a-z0-9]+)?)$/i
  for (const item of [legacy, source]) {
    if (!item) continue
    for (const [key, value] of Object.entries(item)) {
      if (!aliasField.test(key)) continue
      const values = Array.isArray(value) ? value : [value]
      for (const candidate of values) {
        if (typeof candidate === "string" && candidate.trim().length > 0 && candidate.trim().length <= 240) aliases.add(candidate.trim())
      }
    }
  }
  return [...aliases]
}

export function placeResolutionRevision(place: PlaceResolutionTarget): string {
  return JSON.stringify({
    id: place.id,
    name: place.name,
    localName: place.localName,
    address: place.address,
    aliases: placeSearchAliases(place).map(normalizeAlias).sort(),
    coordinate: place.coordinate,
    coordinateKind: place.coordinateKind ?? null,
    coordinateEvidence: place.evidence.filter((item) => item.field === "coordinate").map((item) => ({ id: item.id, status: item.status, sourceUrl: item.sourceUrl, observedAt: item.observedAt, validUntil: item.validUntil })),
  })
}

export function placeResolutionBiasRevision(coordinate: PlaceCoordinate | null | undefined): string {
  return coordinate && validCoordinate(coordinate)
    ? coordinate.map((value) => value.toFixed(6)).join(",")
    : ""
}

export function isPlaceResolutionJobCurrent(
  job: PlaceResolutionJob,
  expectedRevisions: ReadonlyMap<string, string>,
  currentRevisions: ReadonlyMap<string, string>,
  currentBiases: ReadonlyMap<string, PlaceCoordinate>,
): boolean {
  const expectedBiasRevision = placeResolutionBiasRevision(job.geographicBias)
  return job.placeIds.every((placeId) =>
    expectedRevisions.get(placeId) !== undefined
      && currentRevisions.get(placeId) === expectedRevisions.get(placeId)
      && placeResolutionBiasRevision(currentBiases.get(placeId)) === expectedBiasRevision)
}

export function buildPlaceResolutionJobs(
  places: Place[],
  geographicBiases: ReadonlyMap<string, PlaceCoordinate> = new Map(),
): PlaceResolutionJob[] {
  const jobsByKey = new Map<string, PlaceResolutionJob>()
  for (const place of places) {
    if (place.coordinate) continue
    const aliases = placeSearchAliases(place)
    const names = aliases.filter((value) => value !== place.address)
    const address = place.address?.trim() ?? ""
    const queries = [...new Set([
      ...names.map((name) => [name, address].filter(Boolean).join(" ")),
      ...names,
    ].map((query) => query.trim()).filter(Boolean))]
    if (!queries.length) continue
    const geographicBias = geographicBiases.get(place.id) ?? null
    const biasKey = placeResolutionBiasRevision(geographicBias)
    const aliasesKey = aliases.map(normalizeAlias).sort().join("|")
    const key = `${aliasesKey}\u001f${normalizeAlias(address)}\u001f${biasKey}`
    const existing = jobsByKey.get(key)
    if (existing) {
      existing.placeIds.push(place.id)
      existing.queries = [...new Set([...existing.queries, ...queries])]
    } else {
      jobsByKey.set(key, { key, placeIds: [place.id], place: { id: place.id, name: place.name, localName: place.localName, address: place.address, aliases }, queries, geographicBias })
    }
  }
  return [...jobsByKey.values()]
}

export function placeResolutionMatch(place: Pick<Place, "name" | "localName"> & { aliases?: string[] }, candidate: PlaceResolutionCandidate): PlaceResolutionMatch {
  const aliases = [...new Set([place.name, place.localName, ...("aliases" in place && Array.isArray(place.aliases) ? place.aliases : [])].filter((value): value is string => Boolean(value?.trim())).map(normalizeAlias).filter(Boolean))]
  const candidateNames = [candidate.displayName, ...(candidate.matchedNames ?? [])].map(normalizeAlias).filter(Boolean)
  const primaryName = normalizeAlias(candidate.displayName.split(",", 1)[0])
  if (aliases.some((alias) => alias === primaryName || candidateNames.includes(alias))) return "strong"
  const display = candidateNames.join(" ")
  if (aliases.some((alias) => alias.length >= 4 && display.includes(alias))) return "possible"
  if (aliases.some((alias) => candidateNames.some((candidateName) => cjkNameOverlap(alias, candidateName)))) return "possible"
  const words = aliases.flatMap((alias) => alias.match(/[\p{L}\p{N}]{3,}/gu) ?? [])
  const uniqueWords = [...new Set(words)]
  const matchingWords = uniqueWords.filter((word) => display.includes(word)).length
  return uniqueWords.length && matchingWords / uniqueWords.length >= 0.6 ? "possible" : "weak"
}

function cjkNameOverlap(left: string, right: string): boolean {
  const shorter = Array.from(left).length <= Array.from(right).length ? left : right
  const longer = shorter === left ? right : left
  return Array.from(shorter).length >= 3
    && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{3,}/u.test(shorter)
    && longer.includes(shorter)
}

export function placeResolutionContextDistanceMeters(
  geographicBias: PlaceCoordinate | null,
  candidate: Pick<PlaceResolutionCandidate, "coordinate">,
): number | null {
  if (!geographicBias || !validCoordinate(geographicBias) || !validCoordinate(candidate.coordinate)) return null
  return distanceMeters(geographicBias, candidate.coordinate)
}

export function sortPlaceResolutionCandidates(
  job: Pick<PlaceResolutionJob, "place" | "geographicBias">,
  candidates: PlaceResolutionCandidate[],
): PlaceResolutionCandidate[] {
  const rank = { strong: 0, possible: 1, weak: 2 }
  return candidates.map((candidate, index) => ({ candidate, index })).sort((left, right) => {
    const matchDifference = rank[placeResolutionMatch(job.place, left.candidate)] - rank[placeResolutionMatch(job.place, right.candidate)]
    if (matchDifference) return matchDifference
    const leftDistance = placeResolutionContextDistanceMeters(job.geographicBias, left.candidate)
    const rightDistance = placeResolutionContextDistanceMeters(job.geographicBias, right.candidate)
    if (leftDistance !== null && rightDistance !== null && leftDistance !== rightDistance) return leftDistance - rightDistance
    return left.index - right.index
  }).map(({ candidate }) => candidate)
}

function distanceMeters(left: PlaceCoordinate, right: PlaceCoordinate): number {
  const radians = Math.PI / 180
  const latitudeDelta = (right[1] - left[1]) * radians
  const longitudeDelta = (right[0] - left[0]) * radians
  const haversine = Math.min(1, Math.max(0,
    Math.sin(latitudeDelta / 2) ** 2
      + Math.cos(left[1] * radians) * Math.cos(right[1] * radians) * Math.sin(longitudeDelta / 2) ** 2,
  ))
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine))
}

export function automaticPlaceResolutionCandidate(
  job: PlaceResolutionJob,
  candidates: PlaceResolutionCandidate[],
  maxDistanceMeters = 2_500,
): PlaceResolutionCandidate | null {
  if (!job.geographicBias || !Number.isFinite(maxDistanceMeters) || maxDistanceMeters < 0) return null
  const nearbyExactMatches = candidates.filter((candidate) =>
    placeResolutionMatch(job.place, candidate) === "strong"
      && distanceMeters(job.geographicBias!, candidate.coordinate) <= maxDistanceMeters,
  )
  return nearbyExactMatches.length === 1 ? nearbyExactMatches[0] : null
}

export function automaticReferencePlaceResolutionCandidate(
  job: PlaceResolutionJob,
  candidates: PlaceResolutionCandidate[],
): PlaceResolutionCandidate | null {
  if (job.placeIds.length !== 1) return null
  const strongMatches = candidates.filter((candidate) => placeResolutionMatch(job.place, candidate) === "strong")
  const pointMatches = strongMatches.filter((candidate) => candidate.referenceGeometryType === "Point")
  const candidate = strongMatches.length === 1
    ? strongMatches[0]
    : pointMatches.length === 1 ? pointMatches[0] : null
  if (!candidate) return null
  return candidate.sourceKind === "local_reference" && Boolean(candidate.sourceUrl) ? candidate : null
}

export function isValidPlaceResolutionCandidate(candidate: PlaceResolutionCandidate): boolean {
  if (candidate.address !== undefined && (typeof candidate.address !== "string" || !candidate.address.trim() || candidate.address.length > 800)) return false
  if (candidate.sourceNote !== undefined && (typeof candidate.sourceNote !== "string" || !candidate.sourceNote.trim() || candidate.sourceNote.length > 1000)) return false
  if (!validCoordinate(candidate.coordinate) || (candidate.sourceUrl !== null && safeHttpsUrl(candidate.sourceUrl) !== candidate.sourceUrl)) return false
  if (candidate.sourceKind === "openstreetmap") {
    return (candidate.osmType === "node" || candidate.osmType === "way" || candidate.osmType === "relation")
      && Number.isSafeInteger(candidate.osmId) && (candidate.osmId ?? 0) > 0
      && candidate.sourceUrl === `https://www.openstreetmap.org/${candidate.osmType}/${candidate.osmId}`
  }
  return candidate.sourceKind === "local_reference"
    && Boolean(candidate.referenceFile?.trim())
    && /^[a-f\d]{64}$/i.test(candidate.referenceSha256 ?? "")
    && Boolean(candidate.referenceFeatureId?.trim())
}

function safeHttpsUrl(value: string): string | null {
  try {
    const url = new URL(value)
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null
  } catch { return null }
}

export function placeResolutionCacheKey(endpoint: string, query: string, language: string, geographicBias: PlaceCoordinate | null = null): string {
  const context = geographicBias?.map((value) => value.toFixed(4)).join(",") ?? ""
  const digest = Array.from(sha256(new TextEncoder().encode(`${endpoint}\u0000${query}\u0000${language}\u0000${context}`)), (byte) => byte.toString(16).padStart(2, "0")).join("")
  return `fieldtrip.place-resolution-cache.v1:${digest}`
}

export function readPlaceResolutionCache(storage: Pick<Storage, "getItem">, endpoint: string, query: string, language: string, geographicBias: PlaceCoordinate | null = null, now = Date.now()): CachedPlaceResolution | null {
  let value: unknown
  try { value = JSON.parse(storage.getItem(placeResolutionCacheKey(endpoint, query, language, geographicBias)) ?? "null") }
  catch { return null }
  const item = record(value)
  if (!item || typeof item.fetchedAt !== "number" || !Number.isFinite(item.fetchedAt) || now < item.fetchedAt || now - item.fetchedAt > placeResolutionCacheTtlMs || !Array.isArray(item.candidates)) return null
  try {
    const candidates = item.candidates.map((candidate) => {
      const entry = record(candidate)
      if (!entry || !(entry.osmType === "node" || entry.osmType === "way" || entry.osmType === "relation") || typeof entry.osmId !== "number" || !Number.isSafeInteger(entry.osmId) || !Array.isArray(entry.coordinate) || typeof entry.displayName !== "string" || typeof entry.sourceUrl !== "string") throw new Error()
      const coordinate = entry.coordinate as unknown[]
      if (coordinate.length !== 2 || typeof coordinate[0] !== "number" || typeof coordinate[1] !== "number" || !validCoordinate([coordinate[0], coordinate[1]])) throw new Error()
      const parsedCandidate: PlaceResolutionCandidate = { sourceKind: "openstreetmap", osmType: entry.osmType as PlaceResolutionCandidate["osmType"], osmId: entry.osmId, coordinate: [coordinate[0], coordinate[1]] as PlaceCoordinate, displayName: entry.displayName, ...(typeof entry.address === "string" ? { address: entry.address } : {}), ...(typeof entry.sourceNote === "string" ? { sourceNote: entry.sourceNote } : {}), category: typeof entry.category === "string" ? entry.category : null, type: typeof entry.type === "string" ? entry.type : null, sourceUrl: entry.sourceUrl }
      if (!isValidPlaceResolutionCandidate(parsedCandidate)) throw new Error()
      return parsedCandidate
    })
    return { fetchedAt: item.fetchedAt, candidates }
  } catch { return null }
}

export function writePlaceResolutionCache(storage: Pick<Storage, "setItem">, endpoint: string, query: string, language: string, candidates: PlaceResolutionCandidate[], geographicBias: PlaceCoordinate | null = null, now = Date.now()): void {
  storage.setItem(placeResolutionCacheKey(endpoint, query, language, geographicBias), JSON.stringify({ fetchedAt: now, candidates }))
}

export function applyPlaceCoordinateCandidate(place: Place, candidate: PlaceResolutionCandidate, observedAt = new Date().toISOString()): Place {
  if (place.coordinate) throw new Error("This place already has coordinates. Existing coordinates are protected.")
  if (!isValidPlaceResolutionCandidate(candidate)) throw new Error("The selected place candidate has invalid source identity or coordinates.")
  const evidenceId = candidate.sourceKind === "openstreetmap"
    ? `coordinate:osm:${candidate.osmType}:${candidate.osmId}`
    : `coordinate:reference:${candidate.referenceSha256}:${candidate.referenceFeatureId}`
  const alreadyRecorded = place.evidence.some((item) => item.id === evidenceId)
  if (alreadyRecorded) throw new Error("This source coordinate is already recorded for the place.")
  const addressEvidence = !place.address && candidate.address ? {
    id: `address:${evidenceId}`,
    field: "address",
    sourceUrl: candidate.sourceUrl,
    sourceName: candidate.sourceKind === "local_reference" ? `Attached GeoJSON reference · ${candidate.sourceName ?? candidate.referenceFile}` : "OpenStreetMap place resolution candidate",
    observedAt,
    validUntil: null,
    status: "unverified" as const,
    note: `Address copied from the selected place source: ${candidate.address}. It remains unverified.`,
  } : null
  return {
    ...structuredClone(place),
    address: place.address ?? candidate.address ?? null,
    coordinate: [...candidate.coordinate],
    coordinateKind: "representative_point",
    evidence: [...place.evidence, {
      id: evidenceId,
      field: "coordinate",
      sourceUrl: candidate.sourceUrl,
      sourceName: candidate.sourceKind === "openstreetmap" ? "OpenStreetMap place resolution candidate" : `Attached GeoJSON reference · ${candidate.sourceName ?? candidate.referenceFile}`,
      observedAt,
      validUntil: null,
      status: "unverified",
      note: `Selected place match: ${candidate.displayName}. ${candidate.sourceKind === "local_reference" ? `Imported from ${candidate.referenceFile} (SHA-256 ${candidate.referenceSha256}). ` : ""}${candidate.sourceNote ? `Source note (unverified): ${candidate.sourceNote} ` : ""}Representative point only; this does not confirm a venue entrance, route, schedule, or current access.`,
    }, ...(addressEvidence ? [addressEvidence] : [])],
  }
}
