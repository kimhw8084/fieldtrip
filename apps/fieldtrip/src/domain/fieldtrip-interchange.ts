import { sha256 } from "@noble/hashes/sha2.js"
import { extractSourceAddressRecord, isSourceAddressField } from "./source-normalization"
import { strFromU8, unzipSync, type UnzipFileInfo } from "fflate"
import type { Activity, ActivityKind, Booking, ConditionalPlan, CostLine, Evidence, EvidenceStatus, FamilyProfile, OpenItem, Place, PreflightTask, RouteLeg, Scenario, Segment, TransportMode, Trip } from "./model"

type Row = Record<string, unknown>
export const MAX_TRIP_PACKAGE_BYTES = 100_000_000
export const MAX_REFERENCE_PACKAGE_BYTES = 300_000_000
export const MAX_SOURCE_PDF_BYTES = 25_000_000
export const MAX_PLACE_GEOJSON_BYTES = 5_000_000
const MAX_EXPANDED_BYTES = 20_000_000
const MAX_ENTRY_BYTES = 5_000_000
const MAX_ENTRIES = 100

// Keep user-authored trip data and supported source-only research. Larger
// reference ZIPs may contain build scripts, duplicate releases, and test
// artifacts; those are not executable inputs to this app and are not imported.
const supportedSourceFiles = new Set([
  "trip.json", "itinerary.json", "places.json", "places.geojson", "routes.json", "route_audit.json",
  "transport.json", "evidence.json", "activity_runbook.json", "family.json", "alternatives.json",
  "README_V16_71.md", "V16_71_SOURCE_MANIFEST.json", "booking_action71.csv", "route_query_queue71.csv", "route_endpoints69.csv",
  "meal_execution71.csv", "meal_field_audit71.csv", "meal_revalidation71.csv", "new_transport_evidence71.csv",
  "remaining_evidence71.csv", "subway_station_sequence71.csv", "validation71.json", "work_scope71.csv", "SHA256SUMS71.txt",
  "preflight_tasks.json", "open_items.json", "reservations.json", "costs.json", "place_guides.json",
  "hotel_quotes.json", "meal_cards.json", "r4_rail_reference.json", "r7_ticket_options.json",
  "final_model.json", "README.md", "ITINERARY.md", "ITINERARY_FINAL.md",
  "FIELD_OPERATIONS.md", "FIELD_BOOK.html", "FIELD_BOOK_FINAL.html", "PLACE_GUIDES.md",
  "V10_CHANGES.md", "V11_CHANGES.md", "V13_FINAL_ACCEPTANCE.md", "V14_FINAL_ACCEPTANCE.md",
  "V15_21_ACCEPTANCE.md", "V15_17_ACCEPTANCE.md", "V15_FINAL_RECHECK.md", "V15_FOOD_BOOK.md",
  "V15_FINAL_FOOD_GUIDE.md", "V16_README.md", "V16_6_README.md", "V16_6_START.html",
  "V16_6_RELEASE_SHA256SUMS.txt", "V15_FINAL_COVERAGE.tsv",
  "original.pdf",
  "v1622/README.md", "v1622/coverage.json", "v1622/meal_dossier.json",
  "knowledge/README.md", "knowledge/output/summary.json", "knowledge/output/current_fields.json",
  "knowledge/output/history.json", "knowledge/output/prices.json", "knowledge/output/tasks.json",
  "knowledge/output/sources.json", "knowledge/output/nonfood_sources.json",
  "knowledge/output/nonfood_source_index.tsv", "knowledge/output/operational_handoff.json",
])

function row(value: unknown): Row { return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : {} }
function rows(value: unknown): Row[] { return Array.isArray(value) ? value.map(row) : [] }
function str(value: unknown, fallback = ""): string { return typeof value === "string" ? value.trim() : fallback }
function limit(value: unknown, max: number, fallback = ""): string { return str(value, fallback).slice(0, max) }
function placeReferenceKey(value: unknown): string { return str(value).normalize("NFKC").replace(/\s+/gu, " ").toLowerCase() }
function placeSourceAliases(source: Row): string[] {
  const aliases = new Set<string>()
  const aliasField = /^(?:name(?:_[a-z]{2,3}(?:-[a-z0-9]+)?)?|map_query|aliases?|alt_name|official_name|alternative_names?|search_aliases)$/i
  for (const [key, value] of Object.entries(source)) {
    if (!aliasField.test(key) && !isSourceAddressField(key)) continue
    for (const candidate of Array.isArray(value) ? value : [value]) {
      if (typeof candidate === "string" && candidate.trim().length > 0 && candidate.trim().length <= 500) aliases.add(candidate.trim())
    }
  }
  return [...aliases]
}
function placeAddress(...sources: Row[]) {
  return extractSourceAddressRecord(...sources)
}
function list(value: unknown, max = 200): string[] { return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(0, max) : [] }
function sourceOptions(value: unknown): string[] { return list(value, 100).map((item) => item.slice(0, 160)) }
function num(value: unknown): number | null {
  const result = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN
  return Number.isFinite(result) ? result : null
}
function https(value: unknown): string | null {
  if (typeof value !== "string") return null
  try { const url = new URL(value); return url.protocol === "https:" ? url.href.slice(0, 2048) : null } catch { return null }
}
function clock(value: unknown): string | null {
  const match = str(value).match(/(?:^|T)(\d{1,2}):(\d{2})(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?$/)
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return null
  return String(Number(match[1])).padStart(2, "0") + ":" + match[2]
}
function validDate(value: unknown): string | null {
  const valueText = str(value)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(valueText)) return null
  const parsed = new Date(valueText + "T12:00:00Z")
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === valueText ? valueText : null
}
function mode(value: unknown): TransportMode {
  const valueText = str(value).toLowerCase()
  if (valueText === "jr") return "rail"
  if (["walk", "rail", "metro", "bus", "shuttle", "ropeway", "ferry", "flight", "bike", "drive", "taxi", "transfer"].includes(valueText)) return valueText as TransportMode
  return "unknown"
}
function sublegKind(value: unknown): Segment["kind"] {
  const valueText = str(value).toLowerCase()
  if (valueText === "walk") return "walk"
  if (valueText === "wait") return "wait"
  if (valueText === "transfer") return "transfer"
  if (valueText === "buffer") return "buffer"
  return mode(valueText) === "unknown" ? "unknown" : "ride"
}
function statusText(value: unknown): string { return str(value, "unknown").replaceAll("_", " ").slice(0, 160) }
function evidenceStatus(value: unknown): EvidenceStatus {
  const status = str(value).toLowerCase()
  if (["official_current", "official", "verified"].includes(status)) return "verified"
  if (status === "unverified") return "unverified"
  if (/older|prior|stale|expired/.test(status)) return "stale"
  if (/blocked|conflict/.test(status)) return "conflict"
  if (/planned|target/.test(status)) return "planned"
  if (/estimate|candidate|ota_calendar/.test(status)) return "estimate"
  if (/reference|map|listing|user_report|partial|shop/.test(status)) return "unverified"
  return "unknown"
}
function timingStatus(value: unknown, evidence: Evidence[]): EvidenceStatus {
  const status = str(value).toLowerCase()
  if (/older|prior_timetable/.test(status)) return "stale"
  if (/unpublished/.test(status)) return "unverified"
  if (/flight_scenario|candidate/.test(status)) return "estimate"
  if (/planned_target/.test(status)) return "planned"
  if (status.startsWith("published")) return evidence.some((item) => item.status === "verified") ? "verified" : "unverified"
  return "unknown"
}
function coordinate(value: unknown): [number, number] | null {
  const pair = Array.isArray(value) && value.length === 2
    ? value
    : value !== null && typeof value === "object" && !Array.isArray(value)
      ? [row(value).lon, row(value).lat]
      : null
  if (!pair) return null
  const [longitude, latitude] = pair
  if (typeof longitude !== "number" || typeof latitude !== "number" || longitude < -180 || longitude > 180 || latitude < -90 || latitude > 90) return null
  return [longitude, latitude]
}
function hash(bytes: Uint8Array): string { return Array.from(sha256(bytes), (value) => value.toString(16).padStart(2, "0")).join("") }
function bytesToBase64(bytes: Uint8Array): string {
  let binary = ""
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  return btoa(binary)
}
function sourceFileRecords(files: Record<string, Uint8Array>) {
  return Object.entries(files).map(([file, bytes]) => {
    if (file.toLowerCase().endsWith(".pdf")) {
      if (bytes.length < 8 || strFromU8(bytes.subarray(0, 5)) !== "%PDF-") throw new Error("Reference package contains an invalid PDF document.")
      return { file, sha256: hash(bytes), payload: bytesToBase64(bytes), mimeType: "application/pdf" }
    }
    const source = strFromU8(bytes)
    return { file, sha256: hash(bytes), payload: /\.(json|geojson)$/i.test(file) ? JSON.parse(source) as unknown : source }
  })
}
function activityKind(item: Row): ActivityKind {
  if (str(item.mode).toLowerCase() !== "stay") return "transport"
  const text = str(item.title_ko) + " " + str(item.notes)
  if (/점심|저녁|아침|조식|식사|식당|음식|라멘|카레|카페|restaurant|lunch|dinner|breakfast/i.test(text)) return "meal"
  if (/휴식|수면|낮잠|숙박|체크인|회복|휴게|rest|nap|sleep|hotel/i.test(text)) return "rest"
  return "place"
}
function archiveFiles(data: Uint8Array, maxBytes = MAX_TRIP_PACKAGE_BYTES, archiveLabel = "Trip package"): Record<string, Uint8Array> {
  if (data.byteLength > maxBytes) throw new Error(`${archiveLabel} exceeds the ${Math.round(maxBytes / 1_000_000)} MB import limit.`)
  let expanded = 0
  let count = 0
  const seen = new Set<string>()
  const filter = (info: UnzipFileInfo) => {
    if (!supportedSourceFiles.has(info.name) && !info.name.toLowerCase().endsWith(".geojson")) return false
    if (info.name === "FIELD_BOOK.html" && info.originalSize > 1_000_000) return false
    if (seen.has(info.name)) throw new Error("Trip package contains duplicate file names.")
    seen.add(info.name)
    count += 1
    expanded += info.originalSize
    if (count > MAX_ENTRIES || info.originalSize > MAX_ENTRY_BYTES || expanded > MAX_EXPANDED_BYTES) throw new Error("Trip package expands beyond the safe import limits.")
    return true
  }
  try { return unzipSync(data, { filter }) } catch (error) {
    if (error instanceof Error && /safe import limits|duplicate file/.test(error.message)) throw error
    throw new Error("Trip package could not be read as a supported ZIP archive.", { cause: error })
  }
}
function decode(files: Record<string, Uint8Array>): Map<string, unknown> {
  return new Map(Object.entries(files).map(([name, bytes]) => {
    const source = strFromU8(bytes)
    return [name, /\.(json|geojson)$/i.test(name) ? JSON.parse(source) as unknown : source]
  }))
}
function sourceUrlFor(ids: unknown, evidenceById: Map<string, Evidence>, allowUnverifiedReference = false): string | null {
  for (const id of list(ids)) {
    const evidence = evidenceById.get(id)
    if (evidence?.sourceUrl && (evidence.status === "verified" || allowUnverifiedReference)) return evidence.sourceUrl
  }
  return null
}
function connectSourceRouteRows(routeRows: Row[], activities: Activity[], dayDate: string, evidenceById: Map<string, Evidence>, resolvePlaceId: (value: unknown) => string | null, placesById: Map<string, Place>): RouteLeg[] {
  const result: RouteLeg[] = []
  const activeActivities = activities.filter((activity) => activity.status !== "skipped")
  for (const [routeIndex, route] of routeRows.entries()) {
    const fromPlaceReference = limit(str(route.from_place) || str(route.from), 160)
    const toPlaceReference = limit(str(route.to_place) || str(route.to), 160)
    const fromPlaceId = resolvePlaceId(fromPlaceReference) ?? fromPlaceReference
    const toPlaceId = resolvePlaceId(toPlaceReference) ?? toPlaceReference
    if (!fromPlaceReference || !toPlaceReference || fromPlaceId === toPlaceId) continue
    const fromIndexes = activeActivities.flatMap((activity, index) => (activity.transport?.toPlaceId ?? activity.placeId) === fromPlaceId ? [index] : [])
    const toIndexes = activeActivities.flatMap((activity, index) => (activity.transport?.fromPlaceId ?? activity.placeId) === toPlaceId ? [index] : [])
    const pair = fromIndexes.flatMap((fromIndex) => toIndexes.filter((toIndex) => toIndex > fromIndex).map((toIndex) => ({ fromIndex, toIndex })))
      .sort((left, right) => (left.toIndex - left.fromIndex) - (right.toIndex - right.fromIndex))[0]
    if (!pair) continue
    const fromActivity = activeActivities[pair.fromIndex]
    const toActivity = activeActivities[pair.toIndex]
    const routeMode = mode(route.mode)
    const routeActivity = activeActivities.find((activity) => activity.id === str(route.id))
    const routeActivityMatchesEndpoints = routeActivity?.transport?.fromPlaceId === fromPlaceId && routeActivity.transport.toPlaceId === toPlaceId
    const routeActivityTiming = routeActivityMatchesEndpoints ? routeActivity : undefined
    const sourceEvidence = list(route.source_ids).map((sourceId) => evidenceById.get(sourceId)).filter((item): item is Evidence => item !== undefined)
    const points = Array.isArray(route.geometry) ? route.geometry.map(coordinate).filter((point): point is [number, number] => point !== null).slice(0, 20_000) : []
    const geometryStatus = str(route.geometry_status).toLowerCase()
    const hasVerifiedRouteEvidence = sourceEvidence.some((item) => item.status === "verified")
    const hasLinkedRouteReference = sourceEvidence.some((item) => item.sourceUrl !== null)
    const geometryAvailable = points.length > 1 && (
      (geometryStatus === "verified" && hasVerifiedRouteEvidence)
      || (geometryStatus === "reference" && hasLinkedRouteReference)
    )
    const referenceDuration = geometryAvailable ? num(route.duration_min_reference) : null
    const referenceDurationAvailable = referenceDuration !== null && referenceDuration >= 0 && referenceDuration <= 1440
    const duration = referenceDurationAvailable ? referenceDuration : routeActivityTiming?.durationMinutes ?? null
    const sourceName = limit(route.id, 240) || `source route ${routeIndex + 1}`
    const routeIdentity = `${sourceName}:${dayDate}:${routeIndex}`
    const sourceUrl = sourceUrlFor(route.source_ids, evidenceById, geometryStatus === "reference")
    const segment: Segment = {
      id: `${routeIdentity}:reference`, kind: routeMode === "walk" ? "walk" : routeMode === "unknown" ? "unknown" : "ride", mode: routeMode,
      fromPlaceId, toPlaceId,
      departure: routeActivityTiming?.targetStart ?? null,
      arrival: routeActivityTiming?.targetEnd ?? null,
      durationMinutes: duration !== null && duration >= 0 && duration <= 1440 ? duration : null,
      durationStatus: referenceDurationAvailable ? "estimate" : routeActivityTiming?.timeStatus ?? "unknown",
      distanceKm: geometryAvailable ? num(route.distance_km) : null,
      geometry: geometryAvailable ? points : null,
      geometryQuality: geometryAvailable ? geometryStatus === "verified" ? "verified" : "reference" : "unknown",
      boardAt: routeActivityTiming?.transport?.boardAt ?? null,
      exitAt: routeActivityTiming?.transport?.exitAt ?? null,
      operatorPolicy: routeActivityTiming?.transport?.operatorPolicy ?? null,
      sourceUrl: sourceUrl ?? routeActivityTiming?.transport?.sourceUrl ?? null,
      sourceName,
      note: geometryAvailable
        ? `Imported sourced route reference (${statusText(route.geometry_status)}). The line is reference-only; its schedule and family access are separate source facts, not confirmed by this geometry.`
        : `Imported route source status: ${statusText(route.geometry_status)}. Geometry is not attached. Source itinerary times retain status ${routeActivityTiming?.timeStatus ?? "unknown"}; current service, platform, fare and family access remain unverified.`,
    }
    result.push({
      id: routeIdentity, fromActivityId: fromActivity.id, toActivityId: toActivity.id,
      mode: routeMode,
      label: `${placesById.get(fromPlaceId)?.name ?? fromPlaceReference} → ${placesById.get(toPlaceId)?.name ?? toPlaceReference}`,
      segments: [segment],
      geometryQuality: segment.geometryQuality, branchKind: "main", continuityGroup: null, reconnectRequired: false,
      legacySource: { sourceRouteId: sourceName, sourceRouteIndex: routeIndex },
    })
  }
  return result
}
function costLines(source: Row, evidenceById: Map<string, Evidence>): CostLine[] {
  const result: CostLine[] = []
  rows(source.flight_observations).forEach((item, index) => {
    const currency = str(item.currency, "JPY").toUpperCase()
    const amount = num(item.amount)
    let digits = 2
    try { digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2 } catch { /* Invalid currencies remain unknown. */ }
    const amountMinor = amount === null || amount < 0 || amount * 10 ** digits > 1_000_000_000 ? null : Math.round(amount * 10 ** digits)
    result.push({ id: "flight-quote:" + (index + 1), label: limit("Flight observation · " + str(item.seller, "Option " + (index + 1)), 500), amountMinor, currency: /^[A-Z]{3}$/.test(currency) ? currency : "JPY", quantity: 1, category: "transport", status: "unknown", sourceUrl: sourceUrlFor(item.source_ids, evidenceById), note: limit("Observed " + str(item.observed, "date not supplied") + "; " + str(item.scope, "scope not supplied") + ". Quote only; no booking or current availability is implied.", 5000) })
  })
  rows(source.hotel_quotes).forEach((item, index) => {
    const amount = num(item.checkout_total_jpy ?? item.sum_jpy)
    if (amount !== null && (amount < 0 || amount > 1_000_000_000)) return
    const basis = item.checkout_total_jpy === null || item.checkout_total_jpy === undefined ? "Source subtotal" : "Source checkout total"
    const tax = item.local_accommodation_tax_excluded === true ? " Local accommodation tax was excluded in the source quote." : ""
    result.push({ id: "hotel-quote:" + limit(item.id, 120, String(index + 1)), label: limit("Hotel quote · " + str(item.hotel, "Option " + (index + 1)), 500), amountMinor: amount === null ? null : Math.round(amount), currency: "JPY", quantity: 1, category: "stay", status: "unknown", sourceUrl: sourceUrlFor(item.source_ids, evidenceById), note: limit(basis + "; observed " + str(item.observed_date, "date not supplied") + ". Not selected or booked; recheck dates, inventory, infant policy and taxes." + tax, 5000) })
  })
  rows(source.public_tariffs).forEach((item, index) => {
    const amount = num(item.total_jpy)
    if (amount !== null && (amount < 0 || amount > 1_000_000_000)) return
    result.push({ id: "public-tariff:" + limit(item.id, 120, String(index + 1)), label: limit("Public tariff · " + str(item.id, "Option " + (index + 1)), 500), amountMinor: amount === null ? null : Math.round(amount), currency: "JPY", quantity: 1, category: "transport", status: "planned", sourceUrl: sourceUrlFor(item.sources, evidenceById), note: "Source-published tariff observation. Verify the current schedule and fare before purchase." })
  })
  return result
}

/** Converts a supported Hokkaido interchange ZIP into a local trip, preserving source files and unknowns. */
function importHokkaidoTripFiles(files: Record<string, Uint8Array>): Trip {
  const required = ["trip.json", "itinerary.json", "places.json", "routes.json", "transport.json", "evidence.json", "activity_runbook.json", "family.json"]
  const missing = required.filter((name) => !files[name])
  if (missing.length) throw new Error("Trip package is missing required files: " + missing.join(", ") + ".")
  const payloads = decode(files)
  const meta = row(payloads.get("trip.json"))
  if (meta.schema_version !== "hokkaido-interchange-1.1") throw new Error("Unsupported trip package version.")
  const timezone = limit(meta.timezone, 120)
  try {
    if (!timezone) throw new Error("Missing time zone.")
    new Intl.DateTimeFormat("en-US", { timeZone: timezone })
  } catch {
    throw new Error("Trip package must include a valid time zone.")
  }
  const sourceEvidence: Evidence[] = rows(payloads.get("evidence.json")).map((item, index) => {
    const checked = validDate(item.checked_date)
    return { id: limit(item.id, 160, "source:" + (index + 1)), field: limit(item.scope, 160, "source reference"), sourceUrl: https(item.url), sourceName: null, observedAt: checked ? checked + "T12:00:00.000Z" : null, validUntil: null, status: evidenceStatus(item.status), note: "Imported source status: " + statusText(item.status) + ". Recheck time-sensitive facts before travel." }
  })
  const evidenceById = new Map(sourceEvidence.map((item) => [item.id, item]))
  const guideById = new Map(rows(payloads.get("place_guides.json")).map((item) => [str(item.place_id), item]))
  const places: Place[] = rows(payloads.get("places.json")).map((item, index) => {
    const id = limit(item.id, 160, "place:" + (index + 1))
    const guide = row(guideById.get(id))
    const coordinateStatus = str(item.coordinate_status)
    const sourced = /^sourced_(representative_point|facility_proxy)$/.test(coordinateStatus) ? coordinate(item.coordinate) : null
    const linked = [...new Set([...list(item.source_ids), ...list(guide.source_ids)])].map((sourceId) => evidenceById.get(sourceId)).filter((value): value is Evidence => value !== undefined)
    const locationEvidence: Evidence[] = sourced ? [{ id: ("coordinate:" + id).slice(0, 160), field: "coordinate", sourceUrl: null, sourceName: null, observedAt: null, validUntil: null, status: "estimate", note: "Imported " + coordinateStatus + "; representative point only, not a confirmed venue entrance." }] : []
    const addressRecord = placeAddress(item, guide)
    const address = addressRecord?.address ?? null
    const addressEvidence: Evidence[] = addressRecord ? [{ id: ("address:" + id).slice(0, 160), field: "address", sourceUrl: null, sourceName: "Imported source place record", observedAt: null, validUntil: null, status: "unverified", note: `Copied from explicit ${addressRecord.field} source field. The original record is preserved; the address was not independently rechecked.` }] : []
    const coordinateKind = coordinateStatus === "sourced_representative_point" ? "representative_point" : coordinateStatus === "sourced_facility_proxy" ? "facility_proxy" : null
    return { id, name: limit(item.name_ko, 500, str(item.name_ja, id)), localName: limit(item.name_ja, 500) || null, coordinate: sourced, coordinateKind, address, sourceUrl: linked.find((evidence) => evidence.status === "verified" && evidence.sourceUrl)?.sourceUrl ?? null, evidence: [...linked, ...locationEvidence, ...addressEvidence], familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null }, photoIds: [], legacySource: { source: item, fieldGuide: guide, coordinateStatus } }
  })
  const placeById = new Map(places.map((item) => [item.id, item]))
  const placeIdsByReference = new Map<string, Set<string>>()
  for (const item of rows(payloads.get("places.json"))) {
    const placeId = limit(item.id, 160)
    if (!placeId) continue
    for (const reference of [item.id, ...placeSourceAliases(item)]) {
      const key = placeReferenceKey(reference)
      if (!key) continue
      const placeIds = placeIdsByReference.get(key) ?? new Set<string>()
      placeIds.add(placeId)
      placeIdsByReference.set(key, placeIds)
    }
  }
  const resolveSourcePlaceId = (reference: unknown) => {
    const placeIds = placeIdsByReference.get(placeReferenceKey(reference))
    return placeIds?.size === 1 ? [...placeIds][0] ?? null : null
  }
  const routeRows = rows(payloads.get("routes.json"))
  const routeByPair = new Map<string, Row[]>()
  for (const route of routeRows) {
    const key = str(route.from_place, str(route.from)) + "\0" + str(route.to_place, str(route.to))
    routeByPair.set(key, [...(routeByPair.get(key) ?? []), route])
  }
  const transportByPair = new Map<string, Row[]>()
  for (const item of rows(payloads.get("transport.json"))) {
    const key = str(item.from_place) + "\0" + str(item.to_place)
    transportByPair.set(key, [...(transportByPair.get(key) ?? []), item])
  }
  const runbookById = new Map(rows(payloads.get("activity_runbook.json")).map((item) => [str(item.activity_id), item]))
  const rawDays = Object.entries(row(payloads.get("itinerary.json"))).flatMap(([key, raw]) => {
    const day = row(raw)
    const dayDate = validDate(day.date)
    return dayDate && Array.isArray(day.activities) ? [{ key, date: dayDate, items: rows(day.activities) }] : []
  }).sort((left, right) => left.date.localeCompare(right.date))
  if (!rawDays.length) throw new Error("Trip package has no valid itinerary dates.")
  const tripId = "import:" + crypto.randomUUID()
  const scenarioId = "baseline:" + tripId
  const days: Scenario["days"] = rawDays.map(({ key, date: dayDate, items }) => {
    const activities: Activity[] = items.map((item, index) => {
      const id = limit(item.id, 160, "activity:" + key + ":" + (index + 1))
      const placeId = resolveSourcePlaceId(item.to_place) ?? resolveSourcePlaceId(item.from_place)
      const place = placeId ? placeById.get(placeId) : undefined
      const runbook = runbookById.get(id) ?? {}
      const execution = row(item.execution)
      const sourceIds = [...list(item.source_ids), ...list(execution.source_ids), ...list(runbook.source_ids)]
      const linked = sourceIds.map((sourceId) => evidenceById.get(sourceId)).filter((value): value is Evidence => value !== undefined)
      const start = clock(item.start)
      const end = clock(item.end)
      const rawDuration = num(item.duration_min)
      const duration = rawDuration !== null && rawDuration >= 0 && rawDuration <= 1440 ? rawDuration : null
      const prioritySource = str(item.priority).toUpperCase()
      const priority: Activity["priority"] = prioritySource === "LOCK" || prioritySource === "P0" ? "core" : prioritySource === "P1" ? "strong" : prioritySource === "P3" ? "recovery" : "optional"
      const kind = activityKind(item)
      const activityMode = mode(item.mode)
      const route = (routeByPair.get(str(item.from_place) + "\0" + str(item.to_place)) ?? []).find((candidate) => mode(candidate.mode) === activityMode)
      const routeEvidence = [...linked, ...list(route?.source_ids).map((sourceId) => evidenceById.get(sourceId)).filter((value): value is Evidence => value !== undefined)]
      const points = Array.isArray(route?.geometry) ? route.geometry.map(coordinate).filter((point): point is [number, number] => point !== null) : []
      const geometryStatus = str(route?.geometry_status).toLowerCase()
      const sourcedLine = points.length > 1 && routeEvidence.some((evidence) => evidence.status === "verified") && ["verified", "reference"].includes(geometryStatus)
      const transportCandidates = transportByPair.get(str(item.from_place) + "\0" + str(item.to_place)) ?? []
      const matchingTransport = transportCandidates.filter((candidate) => mode(candidate.mode) === activityMode)
      const onlyModeUnknown = transportCandidates.length === 1 && mode(transportCandidates[0].mode) === "unknown"
      const transportInfo = matchingTransport.length === 1 ? matchingTransport[0] : onlyModeUnknown ? transportCandidates[0] : undefined
      const sublegs: Segment[] = rows(item.sublegs).slice(0, 100).map((subleg, sublegIndex) => {
        const rawSublegDuration = num(subleg.duration_min)
        const sublegDuration = rawSublegDuration !== null && rawSublegDuration >= 0 && rawSublegDuration <= 1440 ? rawSublegDuration : null
        return {
          id: `${id}:subleg:${sublegIndex + 1}`,
          kind: sublegKind(subleg.mode),
          mode: mode(subleg.mode),
          fromPlaceId: limit(subleg.from_place, 160) || null,
          toPlaceId: limit(subleg.to_place, 160) || null,
          departure: null,
          arrival: null,
          durationMinutes: sublegDuration,
          durationStatus: sublegDuration === null ? "unknown" : timingStatus(item.timing_status, linked),
          distanceKm: null,
          geometry: null,
          geometryQuality: "unknown",
          boardAt: null,
          exitAt: null,
          operatorPolicy: null,
          sourceUrl: null,
          sourceName: null,
          note: "Imported subleg. Route geometry, segment timing and interchange details remain unverified.",
        }
      })
      const guide = place ? row(guideById.get(place.id)) : {}
      const notes = [str(item.notes), str(transportInfo?.notes), route ? "Route geometry status: " + statusText(route.geometry_status) + "." : "", route && !sourcedLine ? "No verified route geometry is available; no line is drawn on the map." : ""].filter(Boolean).join("\n\n").slice(0, 10000)
      const title = limit(item.title_ko, 500, place?.name ?? "Day " + key + " activity " + (index + 1))
      const activity: Activity = {
        id, placeId, title, localTitle: place?.localName ?? null, kind, priority, status: "planned",
        targetStart: start, targetEnd: end, targetTimeText: start || end ? (start ?? "—") + (end ? "–" + end : "") : limit(item.start, 300) || null,
        timeStatus: timingStatus(item.timing_status, linked), durationMinutes: duration, delayMinutes: 0,
        fixed: prioritySource === "LOCK", fixedReason: prioritySource === "LOCK" ? "The source itinerary marks this block LOCK. Verify current operations before travel." : null,
        openingWindow: null, dependencies: [], evidenceIds: [...new Set([...sourceIds, ...list(runbook.source_ids), ...list(guide.source_ids)])].slice(0, 200),
        operationalNotes: {
          action: limit(runbook.action, 5000) || null, decision: limit(runbook.decision, 5000) || null,
          guideDecision: limit(guide.decision, 5000) || null, onSite: limit(guide.onsite, 5000) || null, sourceLabel: limit(guide.status, 240) || null,
        },
        ...(sublegs.length ? { segments: sublegs } : {}), branchKind: "main", reason: limit(item.notes, 1500), notes, legacySource: item,
      }
      if (kind === "transport") {
        const sourceUrl = sourceUrlFor(sourceIds, evidenceById) ?? sourceUrlFor(route?.source_ids, evidenceById, str(route?.geometry_status).toLowerCase() === "reference")
        const operatorPolicy = [
          transportInfo ? str(transportInfo.advance_booking) : "",
          transportInfo ? str(transportInfo.notes) : "",
        ].filter(Boolean).join(" · ").slice(0, 3000) || null
        const boardingCutoff = num(transportInfo?.boarding_cutoff_min)
        activity.transport = {
          mode: activityMode !== "unknown" ? activityMode : mode(transportInfo?.mode),
          fromPlaceId: resolveSourcePlaceId(item.from_place) ?? limit(item.from_place, 160), toPlaceId: resolveSourcePlaceId(item.to_place) ?? limit(item.to_place, 160),
          geometryQuality: sourcedLine ? (geometryStatus === "verified" ? "verified" : "reference") : "unknown",
          boardAt: transportInfo ? limit(transportInfo.board, 1000) || null : null, exitAt: transportInfo ? limit(transportInfo.exit, 1000) || null : null,
          operatorPolicy,
          sourceUrl, sourceName: limit(route?.id, 240) || limit(transportInfo?.id, 240) || null,
          navigationUrl: https(route?.external_directions),
          ...(transportInfo?.departures !== undefined ? { departureOptions: sourceOptions(transportInfo.departures) } : {}),
          ...(transportInfo?.arrivals !== undefined ? { arrivalOptions: sourceOptions(transportInfo.arrivals) } : {}),
          boardingCutoffMinutes: boardingCutoff !== null && Number.isInteger(boardingCutoff) && boardingCutoff >= 0 && boardingCutoff <= 1440 ? boardingCutoff : null,
          serviceStatus: transportInfo ? evidenceStatus(transportInfo.status) : "unknown",
        }
      }
      return activity
    })
    const startTimes = items.map((item) => clock(item.start)).filter((value): value is string => value !== null)
    const endTimes = items.map((item) => clock(item.end)).filter((value): value is string => value !== null)
    const legs = connectSourceRouteRows(routeRows, activities, dayDate, evidenceById, resolveSourcePlaceId, placeById)
    return { id: "day:" + dayDate, date: dayDate, label: "Day " + key, startTime: startTimes[0] ?? null, endTime: endTimes.at(-1) ?? null, protectedWindows: [], lastDeparture: null, activities, legs }
  })
  const created = new Date().toISOString()
  const scenario: Scenario = { id: scenarioId, name: "Maximum plan", parentScenarioId: null, createdAt: created, immutable: true, days, edits: [] }
  const family = row(payloads.get("family.json"))
  const party = row(family.party)
  const familyProfile: FamilyProfile = {
    adults: num(party.adults), infantAgeMonths: num(party.infant_months),
    policies: Array.isArray(family.policy) ? family.policy.filter((value): value is string => typeof value === "string").map((value) => value.slice(0, 3000)) : [],
    warmRefuges: rows(family.warm_refuges).map((item) => ({ place: limit(item.place, 500), sourceUrl: https(item.source), status: statusText(item.status) })),
    operatorQuestions: typeof family.operator_question_ja === "string" ? [family.operator_question_ja.slice(0, 3000)] : [],
  }
  const conditionalPlans: ConditionalPlan[] = rows(payloads.get("alternatives.json")).map((item, index) => ({
    id: limit(item.id, 160, "alternative:" + (index + 1)), day: item.day === null || item.day === undefined ? null : limit(item.day, 40),
    trigger: limit(item.trigger, 3000), action: limit(item.action, 5000), preserve: list(item.preserve, 100).map((value) => value.slice(0, 1000)),
    replacementPath: typeof item.replacement_path === "string" ? item.replacement_path.slice(0, 5000) : null, sourceIds: list(item.source_ids),
  }))
  const preflightTasks: PreflightTask[] = rows(payloads.get("preflight_tasks.json")).map((item) => ({
    when: limit(item.when, 160), task: limit(item.task, 1000), detail: limit(item.detail, 5000), sourceId: typeof item.source_id === "string" ? item.source_id.slice(0, 160) : null, status: statusText(item.status),
  }))
  const openItems: OpenItem[] = rows(payloads.get("open_items.json")).map((item) => ({ id: limit(item.id, 160), detail: limit(item.detail, 5000), status: statusText(item.status) }))
  const constraints = row(meta.constraints)
  const planningConstraints = Object.entries(constraints).map(([key, value]) => (key.replaceAll("_", " ") + ": " + (Array.isArray(value) ? value.join(", ") : typeof value === "object" && value !== null ? JSON.stringify(value) : String(value))).slice(0, 3000))
  const sourceFiles = sourceFileRecords(files)
  const bookings: Booking[] = rows(payloads.get("reservations.json")).map((item, index) => {
    const signal = (str(item.id) + " " + str(item.pre_request_candidate)).toLowerCase()
    const kind: Booking["kind"] = /flight|nonstop/.test(signal) ? "flight" : /hotel|stay|inn|lodging/.test(signal) ? "stay" : /train|jr|bus|shuttle|ropeway/.test(signal) ? "transport" : /ticket|admission|pass/.test(signal) ? "ticket" : /meal|restaurant|dinner/.test(signal) ? "meal" : "other"
    const rawStatus = str(item.status)
    const status: Booking["status"] = /confirmed/.test(rawStatus) ? "confirmed" : /reserved/.test(rawStatus) ? "reserved" : /cancel/.test(rawStatus) ? "cancelled" : /not_booked|planned/.test(rawStatus) ? "planned" : "unknown"
    const url = https(item.url)
    const alternativeUrl = https(item.alternative_url)
    const target = [str(item.date), str(item.time)].filter(Boolean).join(" ")
    const quoteIds = list(item.quote_ids, 100).map((value) => value.slice(0, 160))
    const notes = [str(item.pre_request_note), str(item.required), target ? "Target: " + target + "." : "", item.price !== null && item.price !== undefined ? "Source price: " + String(item.price) + "." : "", item.deadline ? "Deadline: " + String(item.deadline) + "." : "", item.target_sales_open ? "Target sales open: " + String(item.target_sales_open) + "." : "", quoteIds.length ? "Quote references: " + quoteIds.join(", ") + "." : "", "Imported as a planning record; no booking confirmation was supplied."].filter(Boolean).join("\n").slice(0, 10000)
    return { id: limit(item.id, 160, "reservation:" + (index + 1)), title: limit(item.pre_request_candidate, 500, limit(item.id, 500, "Reservation " + (index + 1))), kind, status, startsAt: null, endsAt: null, provider: url ? new URL(url).hostname : null, sourceUrl: url, alternativeUrl, confirmationCode: null, privateNotes: notes, costLineId: null }
  })
  const rawCost = row(payloads.get("costs.json"))
  return {
    id: tripId, name: limit(meta.title, 240, "Imported family trip"), timezone, locale: "ko",
    archived: false, createdAt: created, baseScenarioId: scenarioId, activeScenarioId: scenarioId, scenarios: [scenario], places,
    bookings, costs: costLines(rawCost, evidenceById), evidence: sourceEvidence, familyProfile, planningConstraints, conditionalPlans,
    preflightTasks, openItems,
    legacySource: { files: sourceFiles },
  }
}

export function importHokkaidoTripZip(data: Uint8Array): Trip {
  return importHokkaidoTripFiles(archiveFiles(data))
}

/** Backwards-compatible name for V11 package importers. */
export const importV11TripZip = importHokkaidoTripZip

/** Adds a validated Hokkaido package as searchable source files without merging its trip data. */
export function attachHokkaidoReferencePackage(trip: Trip, data: Uint8Array, fileName: string, importedAt = new Date().toISOString()) {
  const bundles = trip.sourceBundles ?? []
  if (bundles.length >= 5) throw new Error("This trip already has five attached reference packages. Remove one in a backup before adding another.")

  const archive = archiveFiles(data, MAX_REFERENCE_PACKAGE_BYTES, "Reference package")
  const requiredTripFiles = ["trip.json", "itinerary.json", "places.json", "routes.json", "transport.json", "evidence.json", "activity_runbook.json", "family.json"]
  const sourceFiles = archive["trip.json"]
    ? importHokkaidoTripFiles(archive).legacySource?.files ?? []
    : sourceFileRecords(archive)
  if (!sourceFiles.length) throw new Error("Reference package does not contain supported source files.")
  if (archive["trip.json"] && requiredTripFiles.some((file) => !archive[file])) throw new Error("Reference package contains an incomplete trip package.")
  const packageIdentity = sourceFiles.map(({ file, sha256 }) => `${file}\u0000${sha256}`).sort().join("\n")
  const packageHash = hash(new TextEncoder().encode(packageIdentity))
  if (bundles.some((bundle) => bundle.sha256 === packageHash)) return { trip, addedFiles: 0, skippedFiles: 0, alreadyAttached: true }
  const existingFiles = [
    ...(trip.legacySource?.files ?? []),
    ...bundles.flatMap((bundle) => bundle.files),
  ]
  const existingHashes = new Set(existingFiles.map((file) => file.sha256))
  const newFiles = sourceFiles.filter((file) => !existingHashes.has(file.sha256))
  if (!newFiles.length) return { trip, addedFiles: 0, skippedFiles: sourceFiles.length, alreadyAttached: true }
  if (existingFiles.length + newFiles.length > 100) throw new Error("This trip's searchable source library is full. Export a backup before attaching another package.")

  const safeName = fileName.replace(/[\\/]+/g, "-").trim().slice(0, 240) || "Trip reference package.zip"
  const usedLabels = new Set(bundles.map((bundle) => bundle.label))
  let label = safeName
  let suffix = 2
  while (usedLabels.has(label)) { label = `${safeName.slice(0, 230)} (${suffix})`; suffix += 1 }
  const bundle = {
    id: "source-bundle:" + packageHash.slice(0, 24),
    label,
    sha256: packageHash,
    importedAt,
    files: newFiles,
  }
  return {
    trip: { ...trip, sourceBundles: [...bundles, bundle] },
    addedFiles: newFiles.length,
    skippedFiles: sourceFiles.length - newFiles.length,
    alreadyAttached: false,
  }
}

/** Stores one user-selected PDF as private source material without interpreting its contents. */
export function attachSourcePdf(trip: Trip, data: Uint8Array, fileName: string, importedAt = new Date().toISOString()) {
  if (data.byteLength > MAX_SOURCE_PDF_BYTES) throw new Error("PDF source exceeds the 25 MB attachment limit.")
  if (data.byteLength < 8 || strFromU8(data.subarray(0, 5)) !== "%PDF-") throw new Error("Source document is not a valid PDF.")
  const safeName = fileName.replace(/[\\/]+/g, "-").trim().slice(0, 240) || "Trip source.pdf"
  if (!safeName.toLowerCase().endsWith(".pdf")) throw new Error("Choose a PDF source document.")

  const documentHash = hash(data)
  const bundles = trip.sourceBundles ?? []
  const existingFiles = [
    ...(trip.legacySource?.files ?? []),
    ...bundles.flatMap((bundle) => bundle.files),
  ]
  if (existingFiles.some((file) => file.sha256 === documentHash)) return { trip, addedFiles: 0, skippedFiles: 1, alreadyAttached: true }
  if (bundles.length >= 5) throw new Error("This trip already has five attached reference packages. Remove one in a backup before adding another.")

  const usedLabels = new Set(bundles.map((bundle) => bundle.label))
  const nameWithoutExtension = safeName.slice(0, -4)
  let label = safeName
  let suffix = 2
  while (usedLabels.has(label)) { label = `${nameWithoutExtension.slice(0, 230)} (${suffix}).pdf`; suffix += 1 }
  const [sourceFile] = sourceFileRecords({ [safeName]: data })
  if (!sourceFile) throw new Error("Source document could not be read.")
  const bundle = {
    id: "source-pdf:" + documentHash.slice(0, 24),
    label,
    sha256: documentHash,
    importedAt,
    files: [sourceFile],
  }
  return { trip: { ...trip, sourceBundles: [...bundles, bundle] }, addedFiles: 1, skippedFiles: 0, alreadyAttached: false }
}

/** Attaches a bounded, non-executable GeoJSON point source for local place review. */
export function attachPlaceGeoJsonSource(trip: Trip, data: Uint8Array, fileName: string, importedAt = new Date().toISOString()) {
  if (data.byteLength > MAX_PLACE_GEOJSON_BYTES) throw new Error("GeoJSON place source exceeds the 5 MB attachment limit.")
  const safeName = fileName.replace(/[\\/]+/g, "-").trim().slice(0, 240) || "Place references.geojson"
  if (!safeName.toLowerCase().endsWith(".geojson")) throw new Error("Choose a GeoJSON place reference file.")
  let payload: unknown
  try { payload = JSON.parse(strFromU8(data)) as unknown }
  catch { throw new Error("GeoJSON place source is not valid JSON.") }
  const source = row(payload)
  if (source.type !== "FeatureCollection" || !Array.isArray(source.features) || source.features.length > 20_000) {
    throw new Error("GeoJSON place source must be a FeatureCollection with at most 20,000 features.")
  }
  const hasValidPoint = source.features.some((value) => {
    const feature = row(value)
    const geometry = row(feature.geometry)
    const coordinates = Array.isArray(geometry.coordinates) ? geometry.coordinates : []
    const [longitude, latitude] = coordinates
    return feature.type === "Feature" && geometry.type === "Point"
      && typeof longitude === "number" && Number.isFinite(longitude) && longitude >= -180 && longitude <= 180
      && typeof latitude === "number" && Number.isFinite(latitude) && latitude >= -90 && latitude <= 90
  })
  if (!hasValidPoint) throw new Error("GeoJSON place source contains no valid point features.")
  const [sourceFile] = sourceFileRecords({ [safeName]: data })
  if (!sourceFile) throw new Error("GeoJSON place source could not be read.")
  const bundles = trip.sourceBundles ?? []
  if (bundles.length >= 5) throw new Error("This trip already has five attached reference packages. Remove one in a backup before adding another.")
  const packageHash = hash(new TextEncoder().encode(`${sourceFile.file}\u0000${sourceFile.sha256}`))
  if (bundles.some((bundle) => bundle.sha256 === packageHash)) return { trip, addedFiles: 0, skippedFiles: 0, alreadyAttached: true }
  const existingFiles = [...(trip.legacySource?.files ?? []), ...bundles.flatMap((bundle) => bundle.files)]
  const existingHashes = new Set(existingFiles.map((file) => file.sha256))
  if (existingHashes.has(sourceFile.sha256)) return { trip, addedFiles: 0, skippedFiles: 1, alreadyAttached: true }
  if (existingFiles.length >= 100) throw new Error("This trip's searchable source library is full. Export a backup before attaching another source.")
  const usedLabels = new Set(bundles.map((bundle) => bundle.label))
  const baseLabel = safeName
  let label = baseLabel
  let suffix = 2
  while (usedLabels.has(label)) { label = `${baseLabel.slice(0, 230)} (${suffix}).geojson`; suffix += 1 }
  const bundle = { id: `source-bundle:${packageHash.slice(0, 24)}`, label, sha256: packageHash, importedAt, files: [sourceFile] }
  return { trip: { ...trip, sourceBundles: [...bundles, bundle] }, addedFiles: 1, skippedFiles: 0, alreadyAttached: false }
}

/** Backwards-compatible name for V11 reference attachment. */
export const attachV11ReferencePackage = attachHokkaidoReferencePackage
