import { unzipSync, type UnzipFileInfo } from "fflate"
import type { TransportMode } from "./model"

export type GtfsCoordinate = [longitude: number, latitude: number]
export type GtfsServiceState = "active" | "inactive" | "unknown"
export type GtfsFeedCoverage = "covered" | "outside" | "unknown"

export interface GtfsStop {
  id: string
  name: string
  localName: string | null
  koreanName: string | null
  aliases: string[]
  platform: string | null
  coordinate: GtfsCoordinate | null
}

export interface GtfsJourneyStop {
  id: string
  sequence: number
  name: string
  localName: string | null
  koreanName: string | null
  platform: string | null
  coordinate: GtfsCoordinate | null
}

export interface GtfsFeedSummary {
  publisherName: string
  publisherUrl: string | null
  language: string | null
  startDate: string | null
  endDate: string | null
  version: string | null
  licenseNames: string[]
  licenseUrls: string[]
  stopCount: number
  routeCount: number
  tripCount: number
  shapeCount: number
}

interface GtfsRoute {
  id: string
  name: string
  localName: string | null
  koreanName: string | null
  mode: TransportMode | null
}

interface GtfsTripStop {
  stop: GtfsStop
  sequence: number
  arrival: string | null
  departure: string | null
}

interface GtfsCalendar {
  start: string
  end: string
  weekdays: boolean[]
}

interface GtfsPattern {
  id: string
  route: GtfsRoute
  serviceId: string
  headsign: string
  headsignLocalName: string | null
  headsignKoreanName: string | null
  frequencyBased: boolean
  shape: GtfsCoordinate[] | null
  stops: GtfsTripStop[]
}

export interface GtfsFeed {
  summary: GtfsFeedSummary
  patterns: GtfsPattern[]
  calendars: Map<string, GtfsCalendar>
  exceptions: Map<string, boolean>
}

export interface GtfsRouteCandidate {
  id: string
  date: string
  routeName: string
  routeLocalName: string | null
  routeKoreanName: string | null
  routeMode: TransportMode | null
  headsign: string
  headsignLocalName: string | null
  headsignKoreanName: string | null
  originName: string
  originLocalName: string | null
  originKoreanName: string | null
  originPlatform: string | null
  destinationName: string
  destinationLocalName: string | null
  destinationKoreanName: string | null
  destinationPlatform: string | null
  originDistanceMeters: number | null
  destinationDistanceMeters: number | null
  originMatch: "name" | "coordinate"
  destinationMatch: "name" | "coordinate"
  departure: string | null
  arrival: string | null
  durationMinutes: number | null
  frequencyBased: boolean
  serviceState: GtfsServiceState
  feedCoverage: GtfsFeedCoverage
  geometry: GtfsCoordinate[] | null
  distanceKm: number | null
  transitStops: GtfsJourneyStop[]
}

type CsvRow = Record<string, string>

const MAX_ARCHIVE_BYTES = 30 * 1024 * 1024
const MAX_EXPANDED_BYTES = 100 * 1024 * 1024
const MAX_ENTRY_BYTES = 80 * 1024 * 1024
const MAX_ENTRIES = 17
const MAX_ROWS_PER_TABLE = 1_000_000
const MAX_STOP_NAME_ALIASES = 32
const ALLOWED_FILES = new Set([
  "agency.txt", "stops.txt", "routes.txt", "trips.txt", "stop_times.txt", "shapes.txt",
  "calendar.txt", "calendar_dates.txt", "frequencies.txt", "feed_info.txt", "licenses.txt", "attributions.txt",
  "translations.txt",
])
const EARTH_RADIUS_METERS = 6_371_008.8
const MAX_STOP_MATCH_METERS = 2_000
const NEAREST_STOP_GROUP_METERS = 250

function parseArchive(data: Uint8Array): Record<string, Uint8Array> {
  if (data.byteLength > MAX_ARCHIVE_BYTES) throw new Error("Choose a GTFS feed smaller than 30 MB.")
  let expanded = 0
  let count = 0
  const seen = new Set<string>()
  const filter = (info: UnzipFileInfo) => {
    const parts = info.name.split("/")
    const name = parts.length === 1 ? parts[0] : parts.length === 2 && parts[0] && parts[1] ? parts[1] : ""
    if (info.name.includes("\\") || !name || parts[0] === "." || parts[0] === ".." || !ALLOWED_FILES.has(name.toLowerCase())) return false
    const key = name.toLowerCase()
    if (seen.has(key)) throw new Error("The GTFS feed contains duplicate table files.")
    seen.add(key)
    count += 1
    expanded += info.originalSize
    if (count > MAX_ENTRIES || info.originalSize > MAX_ENTRY_BYTES || expanded > MAX_EXPANDED_BYTES) {
      throw new Error("The GTFS feed expands beyond the local import limits.")
    }
    return true
  }
  try {
    const archive = unzipSync(data, { filter })
    const files: Record<string, Uint8Array> = {}
    for (const [path, contents] of Object.entries(archive)) {
      const name = path.split("/").at(-1)?.toLowerCase()
      if (!name || !ALLOWED_FILES.has(name)) continue
      files[name] = contents
    }
    return files
  } catch (error) {
    if (error instanceof Error && /GTFS feed|duplicate table/.test(error.message)) throw error
    throw new Error("The selected file is not a readable GTFS ZIP feed.", { cause: error })
  }
}

function csvRows(bytes: Uint8Array | undefined, name: string, requiredHeaders: string[] = []): CsvRow[] {
  if (!bytes) {
    if (requiredHeaders.length) throw new Error(`The GTFS feed is missing ${name}.`)
    return []
  }
  let source: string
  try { source = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "") }
  catch (error) { throw new Error(`${name} is not valid UTF-8.`, { cause: error }) }

  const matrix: string[][] = []
  let row: string[] = []
  let field = ""
  let quoted = false
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') { field += '"'; index += 1 }
      else if (char === '"') quoted = false
      else field += char
      continue
    }
    if (char === '"' && field.length === 0) quoted = true
    else if (char === ",") { row.push(field.trim()); field = "" }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && source[index + 1] === "\n") index += 1
      row.push(field.trim()); field = ""
      if (row.some((value) => value !== "")) matrix.push(row)
      row = []
      if (matrix.length > MAX_ROWS_PER_TABLE + 1) throw new Error(`${name} has too many rows for a local feed.`)
    } else field += char
  }
  if (quoted) throw new Error(`${name} contains an unclosed quoted field.`)
  row.push(field.trim())
  if (row.some((value) => value !== "")) matrix.push(row)
  if (!matrix.length) {
    if (requiredHeaders.length) throw new Error(`${name} is empty.`)
    return []
  }
  const headers = matrix[0].map((value) => value.trim())
  if (new Set(headers).size !== headers.length) throw new Error(`${name} contains duplicate column names.`)
  for (const required of requiredHeaders) if (!headers.includes(required)) throw new Error(`${name} is missing the ${required} column.`)
  return matrix.slice(1).map((values) => Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""])))
}

function date(value: string | undefined): string | null {
  if (!value || !/^\d{8}$/.test(value)) return null
  const result = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`
  const parsed = new Date(`${result}T12:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === result ? result : null
}

function routeMode(value: string): TransportMode | null {
  const number = Number(value)
  if (!Number.isInteger(number)) return null
  if (number === 0 || number === 2 || number === 5 || number === 12) return "rail"
  if (number === 1) return "metro"
  if (number === 3 || number === 11) return "bus"
  if (number === 4) return "ferry"
  if (number === 6 || number === 7) return "ropeway"
  return null
}

function coordinate(lonText: string, latText: string): GtfsCoordinate | null {
  const longitudeText = lonText.trim()
  const latitudeText = latText.trim()
  const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/
  if (!decimal.test(longitudeText) || !decimal.test(latitudeText)) return null
  const longitude = Number(longitudeText)
  const latitude = Number(latitudeText)
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude) || longitude < -180 || longitude > 180 || latitude < -90 || latitude > 90) return null
  return [longitude, latitude]
}

function minutes(value: string | null): number | null {
  if (!value || !/^\d{1,3}:[0-5]\d(?::[0-5]\d)?$/.test(value)) return null
  const [hour, minute, second = "0"] = value.split(":")
  return Number(hour) * 60 + Number(minute) + Number(second) / 60
}

function distanceMeters(left: GtfsCoordinate, right: GtfsCoordinate): number {
  const radians = (value: number) => value * Math.PI / 180
  const [lon1, lat1] = left.map(radians)
  const [lon2, lat2] = right.map(radians)
  const deltaLat = lat2 - lat1
  const deltaLon = lon2 - lon1
  const a = Math.sin(deltaLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLon / 2) ** 2
  return EARTH_RADIUS_METERS * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

interface Projection { distance: number; along: number; coordinate: GtfsCoordinate }

function cumulativeDistances(shape: GtfsCoordinate[]): number[] {
  const result = [0]
  for (let index = 1; index < shape.length; index += 1) result.push(result[index - 1] + distanceMeters(shape[index - 1], shape[index]))
  return result
}

function projectPoint(point: GtfsCoordinate, shape: GtfsCoordinate[], cumulative: number[]): Projection | null {
  const meanLat = point[1] * Math.PI / 180
  const xScale = 111_320 * Math.cos(meanLat)
  const yScale = 110_574
  const px = point[0] * xScale
  const py = point[1] * yScale
  const projections: Projection[] = []
  for (let index = 1; index < shape.length; index += 1) {
    const start = shape[index - 1]
    const end = shape[index]
    const ax = start[0] * xScale
    const ay = start[1] * yScale
    const bx = end[0] * xScale
    const by = end[1] * yScale
    const dx = bx - ax
    const dy = by - ay
    const lengthSquared = dx * dx + dy * dy
    if (lengthSquared === 0) continue
    const fraction = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSquared))
    const projected: GtfsCoordinate = [start[0] + (end[0] - start[0]) * fraction, start[1] + (end[1] - start[1]) * fraction]
    projections.push({ distance: distanceMeters(point, projected), along: cumulative[index - 1] + (cumulative[index] - cumulative[index - 1]) * fraction, coordinate: projected })
  }
  projections.sort((left, right) => left.distance - right.distance)
  const best = projections[0]
  const runnerUp = projections.find((candidate) => Math.abs(candidate.along - (best?.along ?? 0)) > 250)
  if (!best || best.distance > MAX_STOP_MATCH_METERS || (runnerUp && runnerUp.distance - best.distance < 20)) return null
  return best
}

function cutShape(shape: GtfsCoordinate[], from: GtfsCoordinate, to: GtfsCoordinate): GtfsCoordinate[] | null {
  if (shape.length < 2) return null
  const cumulative = cumulativeDistances(shape)
  const origin = projectPoint(from, shape, cumulative)
  const destination = projectPoint(to, shape, cumulative)
  if (!origin || !destination || origin.along >= destination.along) return null
  const points: GtfsCoordinate[] = [origin.coordinate]
  for (let index = 1; index < shape.length - 1; index += 1) {
    if (cumulative[index] > origin.along && cumulative[index] < destination.along) points.push(shape[index])
  }
  points.push(destination.coordinate)
  return points.length >= 2 ? points : null
}

function normalizeServiceDate(value: string): string | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return date(value.replaceAll("-", ""))
  return null
}

function serviceState(feed: GtfsFeed, serviceId: string, visitDate: string): GtfsServiceState {
  const normalizedDate = normalizeServiceDate(visitDate)
  if (!normalizedDate) return "unknown"
  const exception = feed.exceptions.get(`${serviceId}:${normalizedDate}`)
  if (exception !== undefined) return exception ? "active" : "inactive"
  const calendar = feed.calendars.get(serviceId)
  if (!calendar) return "unknown"
  if (normalizedDate < calendar.start || normalizedDate > calendar.end) return "inactive"
  const weekday = new Date(`${normalizedDate}T12:00:00Z`).getUTCDay()
  return calendar.weekdays[weekday] ? "active" : "inactive"
}

function feedCoverage(feed: GtfsFeed, visitDate: string): GtfsFeedCoverage {
  const normalizedDate = normalizeServiceDate(visitDate)
  if (!normalizedDate || !feed.summary.startDate || !feed.summary.endDate) return "unknown"
  return normalizedDate >= feed.summary.startDate && normalizedDate <= feed.summary.endDate ? "covered" : "outside"
}

function nearestStops(stops: GtfsTripStop[], coordinate: GtfsCoordinate) {
  const ranked = stops.flatMap((stop, index) => stop.stop.coordinate
    ? [{ stop, index, distance: distanceMeters(coordinate, stop.stop.coordinate) }]
    : [])
    .filter((item) => item.distance <= MAX_STOP_MATCH_METERS)
    .sort((left, right) => left.distance - right.distance)
  const nearest = ranked[0]?.distance
  return nearest === undefined ? [] : ranked.filter((item) => item.distance <= nearest + NEAREST_STOP_GROUP_METERS)
}

function normalizedStopName(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase().replace(/[\p{P}\p{S}\s]+/gu, "")
}

function endpointNameAliases(value: string | null | undefined): Set<string> {
  if (!value?.trim()) return new Set()
  let candidate = value.normalize("NFKC").trim()
  // Board/exit fields often append a stand, platform, or uncertainty note. Keep
  // the named stop itself, but never mine arbitrary prose for a guessed stop.
  candidate = candidate.replace(/\s*[·•|]\s*(?=(?:platform|plat\.?|bay|stand|route|routes|via|toward|to|exact curb|curb position|乗り場|\d+番線|番線|승강장|승차장|exit|entrance)(?:\s|\b|$|\d)).*$/iu, "")
  candidate = candidate.replace(/,\s*(?=(?:platform|plat\.?|bay|stand|乗り場|\d+番線|番線|승강장|승차장)(?:\s|\b|$|\d)).*$/iu, "")
  candidate = candidate.replace(/\s*\((?:platform|bay|stand|乗り場|\d+番線|番線|승강장|승차장)\b[^)]*\)\s*$/iu, "")
  candidate = candidate.replace(/\s+[A-Z]\d{1,3}\s*$/iu, "")
  const variants = new Set([candidate])
  let previous = ""
  while (candidate && candidate !== previous) {
    previous = candidate
    candidate = candidate.replace(/\s+(?:bus terminal|bus center|bus stop|terminal|station|stop|역|駅|sta\.?|eki|정류장)\s*$/iu, "")
    if (candidate) variants.add(candidate)
  }
  return new Set([...variants].map(normalizedStopName).filter((alias) => alias && !/^(?:\d+|platform\d*|stand\d*|bay\d*|exit\d*|entrance\d*|station\d*|stop\d*|terminal\d*|unknown|unconfirmed|tbd|na|none|미확인|불명|미정|未確認|不明|未定)$/u.test(alias)))
}

export function hasMeaningfulGtfsStopName(value: string | null | undefined): boolean {
  return endpointNameAliases(value).size > 0
}

function namedStops(stops: GtfsTripStop[], endpointName: string | null | undefined, reference: GtfsCoordinate | null) {
  const requested = endpointNameAliases(endpointName)
  if (requested.size === 0) return []
  return stops.flatMap((stop, index) => {
    const stopNames = [stop.stop.name, stop.stop.localName, stop.stop.koreanName].filter((value): value is string => Boolean(value))
    if (![...stopNames, ...stop.stop.aliases].some((name) => [...endpointNameAliases(name)].some((alias) => requested.has(alias)))) return []
    return [{ stop, index, distance: reference && stop.stop.coordinate ? distanceMeters(reference, stop.stop.coordinate) : null }]
  })
}

function formatTime(value: string | null): string | null {
  const total = minutes(value)
  if (total === null) return null
  const dayOffset = Math.floor(total / (24 * 60))
  const hour = Math.floor(total / 60) % 24
  const minute = Math.floor(total % 60)
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}${dayOffset ? ` (+${dayOffset}d)` : ""}`
}

export function parseGtfsScheduleZip(data: Uint8Array): GtfsFeed {
  const files = parseArchive(data)
  const agencyRows = csvRows(files["agency.txt"], "agency.txt", ["agency_name", "agency_url", "agency_timezone"])
  const stopRows = csvRows(files["stops.txt"], "stops.txt", ["stop_id", "stop_name"])
  const routeRows = csvRows(files["routes.txt"], "routes.txt", ["route_id", "route_type"])
  const tripRows = csvRows(files["trips.txt"], "trips.txt", ["route_id", "service_id", "trip_id"])
  const stopTimeRows = csvRows(files["stop_times.txt"], "stop_times.txt", ["trip_id", "stop_id", "stop_sequence"])
  const shapeRows = csvRows(files["shapes.txt"], "shapes.txt", files["shapes.txt"] ? ["shape_id", "shape_pt_lat", "shape_pt_lon", "shape_pt_sequence"] : [])
  const frequencyRows = csvRows(files["frequencies.txt"], "frequencies.txt", files["frequencies.txt"] ? ["trip_id", "start_time", "end_time", "headway_secs"] : [])
  const feedInfo = csvRows(files["feed_info.txt"], "feed_info.txt")[0] ?? {}
  const licenseRows = csvRows(files["licenses.txt"], "licenses.txt")
  const translationRows = csvRows(files["translations.txt"], "translations.txt")
  const translations = new Map<string, { localName: string | null; koreanName: string | null }>()
  const stopNameTranslations = new Map<string, string[]>()
  for (const row of translationRows) {
    if (!row.table_name || !row.field_name || !row.record_id || !row.translation) continue
    if (row.table_name === "stops" && row.field_name === "stop_name" && row.language) {
      const aliases = stopNameTranslations.get(row.record_id) ?? []
      const alias = row.translation.slice(0, 500)
      if (!aliases.includes(alias) && aliases.length < MAX_STOP_NAME_ALIASES) {
        aliases.push(alias)
        stopNameTranslations.set(row.record_id, aliases)
      }
    }
    if (row.language !== "en" && row.language !== "ko") continue
    const key = `${row.table_name}:${row.field_name}:${row.record_id}`
    const value = translations.get(key) ?? { localName: null, koreanName: null }
    if (row.language === "en") value.localName = value.localName ?? row.translation
    if (row.language === "ko") value.koreanName = value.koreanName ?? row.translation
    translations.set(key, value)
  }
  const translated = (table: string, field: string, recordId: string) => translations.get(`${table}:${field}:${recordId}`) ?? { localName: null, koreanName: null }

  const stops = new Map<string, GtfsStop>()
  for (const row of stopRows) {
    const id = row.stop_id
    if (!id || stops.has(id)) throw new Error("stops.txt contains a missing or duplicate stop_id.")
    const name = row.stop_name || id
    const stopTranslation = translated("stops", "stop_name", id)
    stops.set(id, { id, name, ...stopTranslation, aliases: [...new Set([name, stopTranslation.localName, stopTranslation.koreanName, ...(stopNameTranslations.get(id) ?? [])].filter((value): value is string => Boolean(value)))], platform: row.platform_code || null, coordinate: coordinate(row.stop_lon, row.stop_lat) })
  }

  const routes = new Map<string, GtfsRoute>()
  for (const row of routeRows) {
    if (!row.route_id || routes.has(row.route_id)) throw new Error("routes.txt contains a missing or duplicate route_id.")
    routes.set(row.route_id, {
      id: row.route_id,
      name: row.route_short_name || row.route_long_name || row.route_id,
      ...translated("routes", "route_long_name", row.route_id),
      mode: routeMode(row.route_type),
    })
  }

  const shapes = new Map<string, { sequence: number; coordinate: GtfsCoordinate }[]>()
  for (const row of shapeRows) {
    const point = coordinate(row.shape_pt_lon, row.shape_pt_lat)
    const sequence = Number(row.shape_pt_sequence)
    if (!row.shape_id || !point || !Number.isFinite(sequence)) continue
    const shape = shapes.get(row.shape_id) ?? []
    shape.push({ sequence, coordinate: point })
    shapes.set(row.shape_id, shape)
  }
  for (const shape of shapes.values()) shape.sort((left, right) => left.sequence - right.sequence)

  const trips = new Map<string, { routeId: string; serviceId: string; shapeId: string; headsign: string; localName: string | null; koreanName: string | null }>()
  for (const row of tripRows) {
    if (!row.trip_id || !row.route_id || !row.service_id || trips.has(row.trip_id)) continue
    trips.set(row.trip_id, { routeId: row.route_id, serviceId: row.service_id, shapeId: row.shape_id || "", headsign: row.trip_headsign || "", ...translated("trips", "trip_headsign", row.trip_id) })
  }
  const frequencyTripIds = new Set(frequencyRows.map((row) => row.trip_id).filter((tripId) => trips.has(tripId)))

  const stopsByTrip = new Map<string, GtfsTripStop[]>()
  for (const row of stopTimeRows) {
    const trip = trips.get(row.trip_id)
    const stop = stops.get(row.stop_id)
    const sequence = Number(row.stop_sequence)
    if (!trip || !stop || !Number.isFinite(sequence)) continue
    const tripStops = stopsByTrip.get(row.trip_id) ?? []
    tripStops.push({ stop, sequence, arrival: row.arrival_time || null, departure: row.departure_time || null })
    stopsByTrip.set(row.trip_id, tripStops)
  }

  const patterns: GtfsPattern[] = []
  for (const [tripId, trip] of trips) {
    const route = routes.get(trip.routeId)
    const shapePoints = shapes.get(trip.shapeId)
    const tripStops = stopsByTrip.get(tripId)
    if (!route || !tripStops || tripStops.length < 2) continue
    tripStops.sort((left, right) => left.sequence - right.sequence)
    const shape = shapePoints && shapePoints.length >= 2 ? shapePoints.map((point) => point.coordinate) : null
    patterns.push({ id: tripId, route, serviceId: trip.serviceId, headsign: trip.headsign, headsignLocalName: trip.localName, headsignKoreanName: trip.koreanName, frequencyBased: frequencyTripIds.has(tripId), shape, stops: tripStops })
  }
  if (!patterns.length) throw new Error("The GTFS feed has no trips with ordered stop times and mapped stops.")

  const calendars = new Map<string, GtfsCalendar>()
  const calendarRows = csvRows(files["calendar.txt"], "calendar.txt")
  for (const row of calendarRows) {
    if (!row.service_id || calendars.has(row.service_id)) continue
    const start = date(row.start_date)
    const end = date(row.end_date)
    if (!start || !end || start > end) continue
    calendars.set(row.service_id, { start, end, weekdays: ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"].map((day) => row[day] === "1") })
  }
  const exceptions = new Map<string, boolean>()
  for (const row of csvRows(files["calendar_dates.txt"], "calendar_dates.txt")) {
    const exceptionDate = date(row.date)
    if (!row.service_id || !exceptionDate) continue
    if (row.exception_type === "1") exceptions.set(`${row.service_id}:${exceptionDate}`, true)
    else if (row.exception_type === "2") exceptions.set(`${row.service_id}:${exceptionDate}`, false)
  }

  const fallbackDates = [...calendars.values()]
  const firstAgency = agencyRows[0] ?? {}
  const startDate = date(feedInfo.feed_start_date) ?? (fallbackDates.length ? fallbackDates.map((item) => item.start).sort()[0] : null)
  const endDate = date(feedInfo.feed_end_date) ?? (fallbackDates.length ? fallbackDates.map((item) => item.end).sort().at(-1) ?? null : null)
  return {
    summary: {
      publisherName: feedInfo.feed_publisher_name || firstAgency.agency_name || "Transit provider not identified",
      publisherUrl: feedInfo.feed_publisher_url || firstAgency.agency_url || null,
      language: feedInfo.feed_lang || firstAgency.agency_lang || null,
      startDate,
      endDate,
      version: feedInfo.feed_version || null,
      licenseNames: [...new Set(licenseRows.map((row) => row.license_id).filter(Boolean))],
      licenseUrls: [...new Set(licenseRows.map((row) => row.license_url).filter((value) => /^https:\/\//i.test(value)))],
      stopCount: stops.size,
      routeCount: routes.size,
      tripCount: trips.size,
      shapeCount: shapes.size,
    },
    patterns,
    calendars,
    exceptions,
  }
}

export function findGtfsRouteCandidates(feed: GtfsFeed, input: {
  mode: TransportMode
  from: GtfsCoordinate | null
  to: GtfsCoordinate | null
  fromStopName?: string | null
  toStopName?: string | null
  date: string
  targetTime?: string | null
  maximumCandidates?: number
}): GtfsRouteCandidate[] {
  if ((!input.from && !input.fromStopName?.trim()) || (!input.to && !input.toStopName?.trim())) return []
  const candidates: { value: GtfsRouteCandidate; targetGap: number }[] = []
  for (const pattern of feed.patterns) {
    if (pattern.route.mode !== input.mode) continue
    // Explicit itinerary boarding and exit stops are stronger endpoint evidence
    // than the surrounding activity/place pin. If supplied, a name mismatch is
    // a real mismatch; do not silently substitute a nearby stop.
    const origins = hasMeaningfulGtfsStopName(input.fromStopName)
      ? namedStops(pattern.stops, input.fromStopName, input.from)
      : input.from ? nearestStops(pattern.stops, input.from) : []
    const destinations = hasMeaningfulGtfsStopName(input.toStopName)
      ? namedStops(pattern.stops, input.toStopName, input.to)
      : input.to ? nearestStops(pattern.stops, input.to) : []
    for (const origin of origins) for (const destination of destinations) {
      if (origin.index >= destination.index) continue
      const geometry = pattern.shape && origin.stop.stop.coordinate && destination.stop.stop.coordinate
        ? cutShape(pattern.shape, origin.stop.stop.coordinate, destination.stop.stop.coordinate)
        : null
      if (pattern.shape && !geometry) continue
      const departureRaw = pattern.frequencyBased ? null : origin.stop.departure ?? origin.stop.arrival
      const arrivalRaw = pattern.frequencyBased ? null : destination.stop.arrival ?? destination.stop.departure
      const departureMinutes = minutes(departureRaw)
      const arrivalMinutesRaw = minutes(arrivalRaw)
      const arrivalMinutes = arrivalMinutesRaw !== null && departureMinutes !== null && arrivalMinutesRaw < departureMinutes ? arrivalMinutesRaw + 24 * 60 : arrivalMinutesRaw
      const duration = departureMinutes === null || arrivalMinutes === null ? null : Math.max(0, Math.round(arrivalMinutes - departureMinutes))
      const targetMinutes = minutes(input.targetTime ?? null)
      const targetGap = targetMinutes === null || departureMinutes === null ? Number.MAX_SAFE_INTEGER : Math.abs(targetMinutes - departureMinutes)
      candidates.push({ value: {
        id: `${pattern.id}:${origin.stop.stop.id}:${destination.stop.stop.id}`,
        date: input.date,
        routeName: pattern.route.name,
        routeLocalName: pattern.route.localName,
        routeKoreanName: pattern.route.koreanName,
        routeMode: pattern.route.mode,
        headsign: pattern.headsign,
        headsignLocalName: pattern.headsignLocalName,
        headsignKoreanName: pattern.headsignKoreanName,
        originName: origin.stop.stop.name,
        originLocalName: origin.stop.stop.localName,
        originKoreanName: origin.stop.stop.koreanName,
        originPlatform: origin.stop.stop.platform,
        destinationName: destination.stop.stop.name,
        destinationLocalName: destination.stop.stop.localName,
        destinationKoreanName: destination.stop.stop.koreanName,
        destinationPlatform: destination.stop.stop.platform,
        originDistanceMeters: origin.distance === null ? null : Math.round(origin.distance),
        destinationDistanceMeters: destination.distance === null ? null : Math.round(destination.distance),
        originMatch: hasMeaningfulGtfsStopName(input.fromStopName) ? "name" : "coordinate",
        destinationMatch: hasMeaningfulGtfsStopName(input.toStopName) ? "name" : "coordinate",
        departure: formatTime(departureRaw),
        arrival: formatTime(arrivalRaw),
        durationMinutes: duration,
        frequencyBased: pattern.frequencyBased,
        serviceState: serviceState(feed, pattern.serviceId, input.date),
        feedCoverage: feedCoverage(feed, input.date),
        geometry,
        distanceKm: geometry ? Math.round(cumulativeDistances(geometry).at(-1)! / 10) / 100 : null,
        transitStops: pattern.stops.slice(origin.index, destination.index + 1).map((item, index) => ({
          id: item.stop.id,
          sequence: index + 1,
          name: item.stop.name,
          localName: item.stop.localName,
          koreanName: item.stop.koreanName,
          platform: item.stop.platform,
          coordinate: item.stop.coordinate,
        })),
      }, targetGap })
    }
  }
  const unique = new Map<string, { value: GtfsRouteCandidate; targetGap: number }>()
  for (const candidate of candidates) {
    const key = candidate.value.id
    const previous = unique.get(key)
    const score = (candidate.value.originDistanceMeters ?? MAX_STOP_MATCH_METERS) + (candidate.value.destinationDistanceMeters ?? MAX_STOP_MATCH_METERS)
    const previousScore = previous ? (previous.value.originDistanceMeters ?? MAX_STOP_MATCH_METERS) + (previous.value.destinationDistanceMeters ?? MAX_STOP_MATCH_METERS) : Number.MAX_SAFE_INTEGER
    if (!previous || score < previousScore) unique.set(key, candidate)
  }
  return [...unique.values()]
    .sort((left, right) => {
      const leftPriority = left.value.serviceState === "active" && left.value.feedCoverage === "covered" ? 0 : left.value.serviceState === "unknown" ? 1 : 2
      const rightPriority = right.value.serviceState === "active" && right.value.feedCoverage === "covered" ? 0 : right.value.serviceState === "unknown" ? 1 : 2
      const leftDistance = (left.value.originDistanceMeters ?? MAX_STOP_MATCH_METERS) + (left.value.destinationDistanceMeters ?? MAX_STOP_MATCH_METERS)
      const rightDistance = (right.value.originDistanceMeters ?? MAX_STOP_MATCH_METERS) + (right.value.destinationDistanceMeters ?? MAX_STOP_MATCH_METERS)
      return leftPriority - rightPriority || left.targetGap - right.targetGap || leftDistance - rightDistance
    })
    .slice(0, input.maximumCandidates ?? 12)
    .map((candidate) => candidate.value)
}
