import rawData from "../data/legacy-sf-source.json"
import rawGeometry from "../data/legacy-sf-geometry.json"
import type { Activity, ActivityKind, DayPlan, Evidence, Place, Priority, RouteLeg, Scenario, Segment, Trip } from "./model"
import { extractSourceAddressRecord } from "./source-normalization"

const LEGACY_DATA_SHA256 = "e3573ad0890f7b0019d471984c8321cdd234c90ce69d70f011f0df27ac30bc16"
const LEGACY_GEOMETRY_SHA256 = "340879a7c59fce5fec3fcdac5c8e35ec2a6a791100b0001be8d7e8c6c964f878"
const data = rawData as LegacyData
const geometry = rawGeometry as unknown as Record<string, LegacyGeometry>

type LegacyData = {
  markers: LegacyMarker[]
  legs: LegacyLeg[]
  timeline: LegacyTimelineItem[]
  dates: { key: string; label: string; label_en: string }[]
  trip: { sightseeing_window?: string; field_languages?: string[] }
  trip_identity: string
  operating_days?: Record<string, { nap_en?: string; leave_en?: string; recovery_en?: string }>
  endpoint_anchors?: Record<string, LegacyEndpointAnchor>
  cost_cockpit?: unknown
  readiness_items?: unknown[]
}

type LegacyEndpointAnchor = {
  lat: number
  lon: number
  role?: string
  region?: string
  privacy_classification?: string
  coordinate_provenance?: string
  [field: string]: unknown
}

type LegacyMarker = {
  place_key: string
  name: string
  lat: number
  lon: number
  maps_url?: string
  occurrences?: { title_en?: string; date_key?: string; time?: string }[]
  [field: string]: unknown
}

type LegacyLeg = {
  leg_id: string
  date: string
  from: string
  to: string
  mode: string
  branch_kind?: RouteLeg["branchKind"]
  continuity_group?: string
  label_en?: string
  label?: string
  geometry_kind?: string
  geometry_source?: string
  source_limitation?: string
  source_url?: string
  note_en?: string
}

type LegacyTimelineItem = {
  id: string
  date_key: string
  date_en?: string
  time?: string
  title_en?: string
  title?: string
  reason_en?: string
  reason?: string
  spatial_keys?: string[]
  kind?: string
  schedule_tier?: string
  schedule_status?: string
  routes?: string[]
  swap_for?: string
  fixed?: boolean
  dependencies?: string[]
}

type LegacyGeometry = {
  status: string
  coordinates?: [number, number][]
  distance_km?: number | null
  duration_min_reference?: number | null
  mode?: string
  source?: string
  source_url?: string
  endpoint_note?: string
}

function id(prefix: string, value: string) {
  return `${prefix}:${value}`
}

function isoDate(dateKey: string) {
  const year = data.trip.sightseeing_window?.slice(0, 4) ?? "2026"
  const [month, day] = dateKey.split("/").map(Number)
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
}

function strictWindow(value: string | undefined): [string, string] | null {
  if (!value) return null
  const match = value.trim().match(/^\s*(?:~\s*)?(\d{1,2}:\d{2})\s*[–-]\s*(?:~\s*)?(\d{1,2}:\d{2})\s*$/)
  if (!match) return null
  const pad = (time: string) => time.replace(/^(\d):/, "0$1:")
  return [pad(match[1]), pad(match[2])]
}

function activityKind(kind: string | undefined, title: string): ActivityKind {
  const value = `${kind ?? ""} ${title}`.toLowerCase()
  if (kind === "travel") return "transport"
  if (/nap|rest|recovery|break|휴식|낮잠/.test(value)) return "rest"
  if (/dinner|lunch|breakfast|meal|ramen|food|curry|cafe|restaurant|식사|점심|저녁/.test(value)) return "meal"
  if (/arrival|check.?in|check.?out|airport|luggage|logistics|도착|체크/.test(value)) return "logistics"
  if (/festival|show|workshop|event|축제|공연/.test(value)) return "event"
  return kind === "place" || kind === "poi" ? "place" : kind === "travel" ? "transport" : "other"
}

function priority(tier: string | undefined): Priority {
  if (tier === "must" || tier === "core") return "core"
  if (tier === "recovery") return "recovery"
  if (tier === "strong" || tier === "conditional") return "strong"
  return "optional"
}

function geometryQuality(status: string | undefined): Segment["geometryQuality"] {
  if (status === "routed_osm") return "reference"
  if (status === "conceptual_ferry") return "schematic"
  return "unknown"
}

function sourceEvidence(field: string, url: string | null, note: string, status: Evidence["status"] = "unverified"): Evidence {
  return { id: id("evidence", `${field}:${url ?? "unknown"}`), field, sourceUrl: url, sourceName: null, observedAt: null, validUntil: null, status, note }
}

export function normalizeLegacyPlace(marker: LegacyMarker): Place {
  const addressRecord = extractSourceAddressRecord(marker)
  return {
    id: marker.place_key,
    name: marker.name,
    localName: null,
    coordinate: [marker.lon, marker.lat],
    coordinateKind: null,
    address: addressRecord?.address ?? null,
    sourceUrl: marker.maps_url ?? null,
    evidence: [
      sourceEvidence("identity", marker.maps_url ?? null, "Migrated place identity; operating details need current verification.", "planned"),
      ...(addressRecord ? [sourceEvidence("address", null, `Copied from explicit ${addressRecord.field} field in the imported source record. The address was not independently rechecked.`)] : []),
    ],
    familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null },
    photoIds: [],
    legacySource: marker,
  }
}

function isPublicEndpointAnchor(anchor: LegacyEndpointAnchor) {
  return anchor.role === "ferry_embarkation" && anchor.privacy_classification !== "private_lodging_endpoint_redacted"
}

function endpointAnchorPlaceId(name: string) {
  return `legacy-endpoint:${name.toLocaleLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`
}

function endpointPlaceId(name: string): string | null {
  const marker = data.markers.find((item) => item.place_key === name || item.name === name)
  if (marker) return marker.place_key
  const anchor = data.endpoint_anchors?.[name]
  return anchor && isPublicEndpointAnchor(anchor) ? endpointAnchorPlaceId(name) : null
}

function makePublicEndpointPlaces(): Place[] {
  return Object.entries(data.endpoint_anchors ?? {}).flatMap(([name, anchor]) => {
    if (!isPublicEndpointAnchor(anchor) || !Number.isFinite(anchor.lat) || !Number.isFinite(anchor.lon)) return []
    const addressRecord = extractSourceAddressRecord(anchor)
    return [{
      id: endpointAnchorPlaceId(name),
      name,
      localName: null,
      coordinate: [anchor.lon, anchor.lat],
      coordinateKind: null,
      address: addressRecord?.address ?? null,
      sourceUrl: null,
      evidence: [
        sourceEvidence("coordinate", null, anchor.coordinate_provenance ?? "Explicit public embarkation anchor; exact vessel track is not asserted."),
        ...(addressRecord ? [sourceEvidence("address", null, `Copied from explicit ${addressRecord.field} field in the imported source record. The address was not independently rechecked.`)] : []),
      ],
      familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null },
      photoIds: [],
      legacySource: { endpointAnchor: anchor },
    }]
  })
}

function endpointTitleMatches(title: string, endpoint: string) {
  const endpointTokens = endpoint.normalize("NFKC").toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  const titleTokens = new Set(title.normalize("NFKC").toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
  const matches = endpointTokens.filter((token) => titleTokens.has(token)).length
  return endpointTokens.length >= 2 && matches >= 2 && matches / endpointTokens.length >= 0.5
}

function makeActivity(item: LegacyTimelineItem): Activity {
  const title = item.title_en || item.title || "Imported activity"
  const window = strictWindow(item.time)
  const placeId = item.spatial_keys?.[0] ?? null
  const branchKind: Activity["branchKind"] = ["main", "conditional", "swap", "bonus", "recovery", "choice"].includes(item.schedule_status ?? "")
    ? item.schedule_status as Activity["branchKind"]
    : item.schedule_tier === "recovery" ? "recovery" : item.swap_for ? "swap" : "main"
  return {
    id: item.id,
    placeId,
    title,
    localTitle: item.title ?? null,
    kind: activityKind(item.kind, title),
    priority: priority(item.schedule_tier),
    status: ["swap", "bonus"].includes(item.schedule_tier ?? "") ? "skipped" : "planned",
    targetStart: window?.[0] ?? null,
    targetEnd: window?.[1] ?? null,
    targetTimeText: item.time ?? null,
    timeStatus: item.time ? "planned" : "unknown",
    durationMinutes: null,
    delayMinutes: 0,
    fixed: item.fixed === true,
    fixedReason: item.fixed === true ? "Source marks this activity fixed." : null,
    openingWindow: null,
    dependencies: item.dependencies ?? [],
    branchKind,
    reason: item.reason_en || item.reason || "",
    notes: "Imported itinerary activity. Verify timing and operation before travel.",
    legacySource: item,
  }
}

function makeSegment(leg: LegacyLeg): Segment {
  const route = geometry[leg.leg_id]
  const quality = geometryQuality(route?.status ?? leg.geometry_kind)
  const geometryLine = (route?.status === "routed_osm" || route?.status === "conceptual_ferry") && (route?.coordinates?.length ?? 0) >= 2 ? route?.coordinates ?? null : null
  const mode: Segment["mode"] = ["walk", "rail", "metro", "bus", "shuttle", "ropeway", "ferry", "flight", "bike", "drive", "taxi", "transfer"].includes(leg.mode)
    ? leg.mode as Segment["mode"]
    : "unknown"
  const durationMinutes = route?.duration_min_reference ?? null
  return {
    id: `${leg.leg_id}:reference`,
    kind: mode === "walk" ? "walk" : "ride",
    mode,
    fromPlaceId: endpointPlaceId(leg.from),
    toPlaceId: endpointPlaceId(leg.to),
    departure: null,
    arrival: null,
    durationMinutes,
    durationStatus: durationMinutes === null ? "unknown" : "estimate",
    distanceKm: route?.distance_km ?? null,
    geometry: geometryLine,
    geometryQuality: quality,
    boardAt: null,
    exitAt: null,
    operatorPolicy: null,
    sourceUrl: route?.source_url ?? leg.source_url ?? null,
    sourceName: route?.source ?? leg.geometry_source ?? null,
    note: route?.endpoint_note ?? leg.source_limitation ?? leg.note_en ?? "",
  }
}

function makeLeg(leg: LegacyLeg): RouteLeg {
  const segment = makeSegment(leg)
  const quality = segment.geometryQuality
  return {
    id: leg.leg_id,
    fromActivityId: leg.from,
    toActivityId: leg.to,
    mode: segment.mode,
    label: leg.label_en || leg.label || `${leg.from} → ${leg.to}`,
    segments: [segment],
    geometryQuality: quality,
    branchKind: leg.branch_kind ?? "main",
    continuityGroup: leg.continuity_group ?? null,
    reconnectRequired: false,
    legacySource: leg,
  }
}

function connectLegacyLegs(sourceLegs: LegacyLeg[], activities: Activity[]): RouteLeg[] {
  const connected: RouteLeg[] = []
  for (const leg of sourceLegs) {
    const fromIndexes = activities.flatMap((activity, index) => activity.placeId === leg.from && activity.status !== "skipped" ? [index] : [])
    const toIndexes = activities.flatMap((activity, index) => activity.placeId === leg.to && activity.status !== "skipped" ? [index] : [])
    const pair = fromIndexes.flatMap((fromIndex) => toIndexes.filter((toIndex) => toIndex > fromIndex).map((toIndex) => ({ fromIndex, toIndex })))
      .sort((a, b) => (a.toIndex - a.fromIndex) - (b.toIndex - b.fromIndex))[0]
    if (pair) {
      connected.push({
        ...makeLeg(leg),
        fromActivityId: activities[pair.fromIndex].id,
        toActivityId: activities[pair.toIndex].id,
      })
      continue
    }

    const anchorId = endpointPlaceId(leg.from)
    const firstTargetIndex = toIndexes[0]
    if (!anchorId || firstTargetIndex === undefined || fromIndexes.length) continue

    if (leg.mode === "ferry") {
      const candidates = activities.slice(0, firstTargetIndex).flatMap((activity, index) =>
        activity.kind === "transport" && !activity.placeId && activity.status !== "skipped" && endpointTitleMatches(activity.title, leg.from)
          ? [{ activity, index }]
          : [],
      )
      if (candidates.length !== 1) continue
      connected.push({
        ...makeLeg(leg),
        fromActivityId: candidates[0].activity.id,
        toActivityId: activities[firstTargetIndex].id,
      })
      continue
    }

    if (leg.mode === "walk") {
      const previous = activities.slice(0, firstTargetIndex).map((activity, index) => ({ activity, index }))
        .filter(({ activity }) => activity.status !== "skipped" && activity.placeId)
        .at(-1)
      const returnFerry = previous && sourceLegs.find((candidate) => candidate.mode === "ferry" && candidate.from === leg.from && candidate.to === previous.activity.placeId)
      const returnCue = previous?.activity.targetTimeText?.match(/\breturn(?:ed)?\b/i)
      const returnSegment = returnFerry ? makeSegment(returnFerry) : null
      if (!previous || !returnFerry || !returnCue || returnSegment?.geometryQuality !== "schematic" || !returnSegment.geometry) continue
      const reverseFerry: Segment = {
        ...returnSegment,
        id: `${returnFerry.leg_id}:return-schematic`,
        fromPlaceId: endpointPlaceId(returnFerry.to),
        toPlaceId: endpointPlaceId(returnFerry.from),
        geometry: [...returnSegment.geometry].reverse(),
        note: `${returnSegment.note} Return direction follows the explicit itinerary return cue; this remains a schematic endpoint connection, not a vessel track or schedule.`,
      }
      const walkingLeg = makeLeg(leg)
      connected.push({
        ...walkingLeg,
        fromActivityId: previous.activity.id,
        toActivityId: activities[firstTargetIndex].id,
        label: `${data.markers.find((marker) => marker.place_key === previous.activity.placeId)?.name ?? previous.activity.title} → ${data.markers.find((marker) => marker.place_key === activities[firstTargetIndex].placeId)?.name ?? activities[firstTargetIndex].title}`,
        segments: [reverseFerry, ...walkingLeg.segments],
        geometryQuality: "reference",
      })
    }
  }
  return connected
}

export function migrateLegacyTrip(): Trip {
  const scenarioId = "baseline:sf"
  const places = [...data.markers.map(normalizeLegacyPlace), ...makePublicEndpointPlaces()]
  const days: DayPlan[] = data.dates.map((date) => {
    const sourceDay = data.timeline.filter((item) => item.date_key === date.key)
    const activities = sourceDay.map(makeActivity)
    const legs = connectLegacyLegs(data.legs.filter((leg) => leg.date === date.key), activities)
    const dayOperations = data.operating_days?.[date.key]
    return {
      id: `day:${date.key}`,
      date: isoDate(date.key),
      label: date.label_en || date.label,
      startTime: null,
      endTime: null,
      protectedWindows: dayOperations?.nap_en ? [{ start: null, end: null, kind: "nap", label: `Protected nap/rest · ${dayOperations.nap_en}` }] : [],
      lastDeparture: null,
      activities,
      legs,
    }
  })

  const baseline: Scenario = {
    id: scenarioId,
    name: "Maximum plan",
    parentScenarioId: null,
    createdAt: "2026-10-02T00:00:00.000Z",
    immutable: true,
    days,
    edits: [],
  }
  return {
    id: "sf-family-2026-final",
    name: "San Francisco · family trip",
    timezone: "America/Los_Angeles",
    locale: "en",
    archived: false,
    createdAt: "2026-10-02T00:00:00.000Z",
    baseScenarioId: scenarioId,
    activeScenarioId: scenarioId,
    scenarios: [baseline],
    places,
    bookings: [],
    costs: [],
    evidence: [
      sourceEvidence("route_geometry", "https://www.openstreetmap.org/copyright", "Cached public OSM reference geometries only; omitted and conceptual routes remain explicit."),
      sourceEvidence("trip_schedule", null, "Source itinerary times are planning targets; no current service schedule is asserted.", "planned"),
    ],
    legacySource: { files: [
      { file: "data/phase7_app_data.json", sha256: LEGACY_DATA_SHA256, payload: rawData },
      { file: "data/route_geometry_cache.json", sha256: LEGACY_GEOMETRY_SHA256, payload: rawGeometry },
    ] },
  }
}

export const legacyMigrationEvidence = {
  sourceFile: "data/phase7_app_data.json",
  sourceSha256: LEGACY_DATA_SHA256,
  geometryFile: "data/route_geometry_cache.json",
  geometrySha256: LEGACY_GEOMETRY_SHA256,
  placeCount: data.markers.length + makePublicEndpointPlaces().length,
  dateCount: data.dates.length,
  timelineCount: data.timeline.length,
  legCount: data.legs.length,
  geometryEntryCount: Object.keys(geometry).length,
}
