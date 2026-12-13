import { Component, Suspense, lazy, useEffect, useRef, useState, type ChangeEvent, type FormEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type CSSProperties } from "react"
import {
  ArrowDown, ArrowUp, ArrowUpRight, CalendarDays, Check, ChevronDown, CircleHelp, Clock3, CloudSun, Footprints,
  Compass, Flag, Heart, MapPin, Moon, MoreHorizontal, Plus, RefreshCw, RotateCcw,
  Pause, Play, Search, Settings2, Sun, Trash2, Undo2, WalletCards, X,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { MlitRailReference } from "@/components/MlitRailReference"
import { FileSource, PMTiles, TileType } from "pmtiles"
import { useTheme } from "@/components/theme-provider"
import { boardingCutoffPlan, calculateDay, connectionTiming, dropFirstActivities, nextTravelCheck } from "@/domain/schedule"
import { label, type LabelKey, type Locale } from "@/domain/labels"
import { scheduleIssueMessage, scheduleIssueSeverityLabel } from "@/domain/issue-copy"
import { attachHokkaidoReferencePackage, attachPlaceGeoJsonSource, attachSourcePdf, importHokkaidoTripZip, MAX_PLACE_GEOJSON_BYTES, MAX_REFERENCE_PACKAGE_BYTES, MAX_SOURCE_PDF_BYTES, MAX_TRIP_PACKAGE_BYTES } from "@/domain/fieldtrip-interchange"
import { findGtfsRouteCandidates, hasMeaningfulGtfsStopName, parseGtfsScheduleZip, type GtfsCoordinate, type GtfsFeed, type GtfsJourneyStop, type GtfsRouteCandidate, type GtfsFeedSummary } from "@/domain/gtfs"
import { importMarkdownItinerary, inspectMarkdownItinerary, type MarkdownItineraryPreview } from "@/domain/markdown-import"
import { preparePrivatePhoto } from "@/domain/private-photo"
import { decryptPrivateBackup, encryptPrivateBackup, isEncryptedBackup } from "@/domain/private-backup"
import { saveFamilySyncCheckpoint, syncFamilyStore, validateFamilySyncEndpoint, type FamilySyncCredentials } from "@/domain/family-sync"
import { createConditionalScenario, createScenario, diffFromBaseline, moveActivity, setActivityFixed, setActivityStatus } from "@/domain/scenarios"
import { appStoreSchema } from "@/domain/schema"
import { isOfflineMapPackSizeSupported, maxOfflineMapPackBytes, missingOfflineMapVectorLayers } from "@/domain/offline-map-limit"
import type { Activity, ActivityKind, AppStore, CostLine, DayPlan, Evidence, EvidenceStatus, Place, PlaceCoordinateKind, RouteLeg, Scenario, Segment, SegmentKind, TransitStop, TransportMode, Trip, TripPhoto } from "@/domain/model"
import { loadLatestUndoSnapshot, loadOfflineMapPack, loadStore, loadUndoHistory, OfflineMapPackIntegrityError, removeLatestUndoSnapshot, removeOfflineMapPack, replaceStore, saveOfflineMapPack, saveStore, saveUndoSnapshot, type OfflineMapPack } from "@/lib/database"
import { sha256Blob } from "@/lib/hash"
import { attachValhallaGeometryReference, requestRouteReference, routeProviderUrl, type ValhallaTravelModel } from "@/domain/valhalla"
import { applyLocalRouteReferencePackage, parseLocalRouteReferencePackage } from "@/domain/local-route-references"
import { isUnselectedLodgingPlace, isValidPlaceResolutionCandidate, placeResolutionRevision, type PlaceResolutionCandidate } from "@/domain/place-resolution"
import { activitySegmentRouteRevision, buildWalkRouteBatch, isWalkRouteWorkItemCurrent, makeWalkReferenceSegment, placeCoordinateRevision, replaceUnresolvedWalkGeometry, replaceUnresolvedWalkSegmentGeometry, routeLegPlaceEndpoints, routeLegRevision } from "@/domain/route-batch"
import { invalidateRoutesForPlaceCoordinateChange, newlyEligibleWalkRouteJobs } from "@/domain/route-recalculation"
import { attachMlitRailCorridorReference, MLIT_RAIL_ATTRIBUTION, MLIT_RAIL_LICENSE_URL, MLIT_RAIL_SOURCE_URL, mlitRailCandidateMatchesSegmentEndpoints, mlitRailSegmentEndpointNamePairs, mlitStationEndpointName, mlitStationPlaceId, normalizeMlitStationName, resolveMlitRailRouteEndpointPlaces, type MlitRailDayRouteCandidate, type MlitRailRouteCandidate } from "@/domain/mlit-rail"
import { MlitRailDayReview } from "@/components/MlitRailDayReview"
import { openMeteoAttributionUrl, openMeteoLicenseUrl, openMeteoTermsUrl, weatherCondition, weatherUnavailableCopy, weatherUnavailableReason, type WeatherLookup } from "@/domain/weather"
import { fetchOpenMeteoForecastDay } from "@/services/open-meteo"
import { buildOperatorSchedule, operatorScheduleInputFor, type OperatorScheduleInput } from "@/domain/operator-schedule"
import { buildDirectionsUrl } from "@/domain/directions"
import { journeyTransitStopsForSegment, routeContinuitySummary, routeJourneyLabel, routeSegmentGeometryLabel, transitStopDisplayName } from "@/domain/map-routes"

type Section = "map" | "plan" | "today" | "bookings" | "more"
type Sheet = "compact" | "expanded" | "full"
type Modal = "trip" | "activity" | "replace" | "cost" | "booking" | "scenario" | "alternative" | "skip" | "markdown" | "encrypted-backup" | null
type PendingMarkdownImport = { fileName: string; source: string; preview: MarkdownItineraryPreview }
type OpeningHoursInput = { opens: string; closes: string; status: EvidenceStatus; sourceUrl: string; checkedOn: string; validUntil: string }
type PlaceCoordinateInput = { longitude: string; latitude: string; kind: PlaceCoordinateKind | ""; status: EvidenceStatus; sourceUrl: string; checkedOn: string; validUntil: string; evidenceNote?: string }
type FamilyAccessField = keyof Place["familyAccess"]
type FamilyAccessInput = { value: string; status: EvidenceStatus; sourceUrl: string; checkedOn: string; validUntil: string }
type RouteLookupState = { targetId: string; status: "loading" | "error"; message: string } | null
type RouteReferenceTarget = { kind: "leg"; leg: RouteLeg } | { kind: "segment"; leg: RouteLeg; segment: Segment } | { kind: "activity"; activity: Activity } | { kind: "activity-segment"; activity: Activity; segment: Segment }
type RouteBatchScope = { dayId: string; legIds?: string[] }
type RouteBatchResult = { saved: number; failed: number; blocked: number; omitted: number; message: string }
type RouteBatchWork = { dayId: string; item: ReturnType<typeof buildWalkRouteBatch>["eligible"][number] }
type GtfsRouteSource = { sourceUrl: string; licenseName: string; licenseUrl: string; attribution: string; fileSha256: string; summary: GtfsFeedSummary }

function gtfsDisplayName(name: string, localName: string | null, koreanName: string | null, locale: Locale): string {
  return locale === "ko" ? koreanName || localName || name : localName || name
}

function transitStopNamesMatch(sourceNames: Array<string | null | undefined>, journeyStop: TransitStop | undefined): boolean {
  if (!journeyStop) return false
  const normalize = (value: string) => value.normalize("NFKC").toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "")
  const source = new Set(sourceNames.filter((value): value is string => Boolean(value?.trim())).map(normalize))
  return [journeyStop.name, journeyStop.localName, journeyStop.englishName, journeyStop.koreanName]
    .filter((value): value is string => Boolean(value?.trim()))
    .some((value) => source.has(normalize(value)))
}

function gtfsRouteDisplayName(candidate: GtfsRouteCandidate, locale: Locale): string {
  const translatedName = locale === "ko" ? candidate.routeKoreanName || candidate.routeLocalName : candidate.routeLocalName
  return translatedName && translatedName !== candidate.routeName
    ? `${candidate.routeName} · ${translatedName}`
    : translatedName || candidate.routeName
}

function gtfsTransitStops(candidate: GtfsRouteCandidate, source: GtfsRouteSource): TransitStop[] {
  const sourceName = `${candidate.routeName} · ${source.summary.publisherName}`.slice(0, 240)
  const license = source.licenseName.trim().slice(0, 240)
  return candidate.transitStops.map((stop) => ({
    id: stop.id,
    sequence: stop.sequence,
    name: stop.name,
    localName: stop.koreanName,
    englishName: stop.localName,
    koreanName: stop.koreanName,
    platform: stop.platform,
    coordinate: stop.coordinate,
    coordinateQuality: stop.coordinate ? "reference" : "unknown",
    sourceUrl: source.sourceUrl,
    sourceName,
    sourceRevision: source.fileSha256,
    attribution: source.attribution.trim(),
    license,
  }))
}

function gtfsSchematicStopPath(stops: GtfsJourneyStop[]): GtfsCoordinate[] | null {
  const coordinates = stops.reduce<GtfsCoordinate[]>((result, stop) => {
    if (!stop.coordinate) return result
    const previous = result.at(-1)
    if (!previous || previous[0] !== stop.coordinate[0] || previous[1] !== stop.coordinate[1]) result.push(stop.coordinate)
    return result
  }, [])
  return coordinates.length >= 2 ? coordinates : null
}

const routeProviderStorageKey = "fieldtrip.valhalla-endpoint"
const autoRefreshWalkRoutesStorageKey = "fieldtrip.auto-refresh-walk-routes"

const MapCanvas = lazy(() => import("@/components/MapCanvas").then((module) => ({ default: module.MapCanvas })))
const MorePanel = lazy(() => import("@/components/MorePanel").then((module) => ({ default: module.MorePanel })))

class LazyPanelErrorBoundary extends Component<{ locale: Locale; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (this.state.failed) {
      const isKorean = this.props.locale === "ko"
      return <section className="panel-load-error" role="alert">
        <h2>{isKorean ? "여행 도구를 불러오지 못했습니다" : "Trip tools couldn't load"}</h2>
        <p>{isKorean ? "다시 불러오면 저장된 일정은 그대로 유지됩니다." : "Reload Fieldtrip to restore trip tools. Your saved trip stays on this device."}</p>
        <Button type="button" size="sm" variant="outline" onClick={() => window.location.reload()}>{isKorean ? "Fieldtrip 다시 불러오기" : "Reload Fieldtrip"}</Button>
      </section>
    }
    return this.props.children
  }
}

const id = () => crypto.randomUUID()
const clockValue = (total: number) => `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`
const emptyDays: DayPlan[] = []
const shortDate = (value: string, locale: Locale) => new Intl.DateTimeFormat(locale === "ko" ? "ko-KR" : "en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${value}T12:00:00Z`))
const fullDate = (value: string, locale: Locale) => new Intl.DateTimeFormat(locale === "ko" ? "ko-KR" : "en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone: "UTC" }).format(new Date(`${value}T12:00:00Z`))
const compactDate = (value: string, locale: Locale) => locale === "ko"
  ? `${Number(value.slice(5, 7))}/${Number(value.slice(8, 10))}`
  : new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${value}T12:00:00Z`))

function newActivity(): Activity {
  return {
    id: id(), placeId: null, title: "New activity", localTitle: null, kind: "place", priority: "optional", status: "planned",
    targetStart: null, targetEnd: null, targetTimeText: null, timeStatus: "unknown", durationMinutes: null, delayMinutes: 0,
    fixed: false, fixedReason: null, openingWindow: null, dependencies: [], branchKind: "main", reason: "", notes: "",
  }
}

function newTrip(name: string, date: string, timezone: string): Trip {
  const tripId = id()
  const scenario: Scenario = {
    id: `baseline:${tripId}`, name: "Maximum plan", parentScenarioId: null, createdAt: new Date().toISOString(), immutable: true,
    days: [{ id: `day:${date}`, date, label: "Day 1", startTime: null, endTime: null, protectedWindows: [], lastDeparture: null, activities: [], legs: [] }], edits: [],
  }
  return {
    id: tripId, name: name.trim(), timezone, locale: "en", archived: false, createdAt: new Date().toISOString(),
    baseScenarioId: scenario.id, activeScenarioId: scenario.id, scenarios: [scenario], places: [], bookings: [], costs: [], evidence: [],
  }
}

function cloneStore(value: AppStore): AppStore {
  return structuredClone(value)
}

function withoutPrivatePhotoAssets(value: AppStore): AppStore {
  const snapshot = cloneStore(value)
  for (const trip of snapshot.trips) delete trip.photos
  return snapshot
}

function preserveCurrentPrivatePhotos(snapshot: AppStore, current: AppStore): AppStore {
  const restored = cloneStore(snapshot)
  for (const trip of restored.trips) {
    const currentTrip = current.trips.find((item) => item.id === trip.id)
    const photos = currentTrip?.photos ?? []
    const existingPhotoIds = new Set(photos.map((photo) => photo.id))
    trip.photos = photos.filter((photo) => trip.places.some((place) => place.photoIds.includes(photo.id)))
    for (const place of trip.places) {
      place.photoIds = place.photoIds.filter((photoId) => !photoId.startsWith("user-photo:") || existingPhotoIds.has(photoId))
    }
  }
  return restored
}

function itineraryTime(activity: Activity, locale: Locale) {
  if (activity.targetTimeText) return activity.targetTimeText
  if (activity.targetStart && activity.targetEnd) return `${activity.targetStart}–${activity.targetEnd}`
  if (activity.targetStart) return `${activity.targetStart} · ${label(locale, "planned")}`
  return label(locale, "unknown")
}

function activityName(activity: Activity, locale: Locale) {
  return locale === "ko" && activity.localTitle ? activity.localTitle : activity.title
}

function durationSummary(activity: Activity, locale: Locale) {
  const sourceMode = activity.transport?.mode ?? activity.segments?.find((segment) => segment.kind !== "wait" && segment.kind !== "buffer")?.mode
  if (sourceMode) {
    const modeName: Record<NonNullable<Activity["transport"]>["mode"], string> = locale === "ko"
      ? { walk: "도보", rail: "철도", metro: "지하철", bus: "버스", shuttle: "셔틀", ropeway: "로프웨이", ferry: "페리", flight: "항공", bike: "자전거", drive: "자동차", taxi: "택시", transfer: "환승", unknown: "미확인 이동" }
      : { walk: "Walk", rail: "Rail", metro: "Metro", bus: "Bus", shuttle: "Shuttle", ropeway: "Ropeway", ferry: "Ferry", flight: "Flight", bike: "Bike", drive: "Drive", taxi: "Taxi", transfer: "Transfer", unknown: "Unknown travel" }
    return `${modeName[sourceMode]} · ${activity.durationMinutes === null ? label(locale, "unknown") : `${activity.durationMinutes} min`}`
  }
  if (activity.kind === "transport") return `${locale === "ko" ? "이동" : "Travel"} · ${label(locale, "unknown")}`
  return activity.durationMinutes === null ? `${label(locale, "dwell")}: ${label(locale, "unknown")}` : `${label(locale, "dwell")}: ${activity.durationMinutes} min`
}

function geometrySourceMetrics(segment: Segment, locale: Locale) {
  const metrics: string[] = []
  const distance = segment.geometryDistanceKm
  if (distance !== null && distance !== undefined) {
    const value = distance < 0.1 ? "<0.1" : distance.toFixed(1)
    metrics.push(locale === "ko" ? `${value} km 경로 형상` : `${value} km route shape`)
  }
  const minutes = segment.geometryDurationMinutes
  if (minutes !== null && minutes !== undefined) {
    const value = minutes > 0 && minutes < 1 ? "<1" : String(Math.round(minutes))
    metrics.push(locale === "ko" ? `경로 모델 예상 ${value}분` : `routing-model estimate ${value} min`)
  }
  const snap = segment.geometryEndpointSnapMeters
  if (snap && (snap.from > 0 || snap.to > 0)) {
    const from = Math.ceil(snap.from)
    const to = Math.ceil(snap.to)
    metrics.push(locale === "ko"
      ? `출발지와 경로 시작점 ${from} m · 도착지와 경로 끝점 ${to} m`
      : `path starts ${from} m from origin and ends ${to} m from destination`)
  }
  return metrics.length ? ` · ${metrics.join(" · ")}` : ""
}

function statusLabel(activity: Activity, locale: Locale) {
  if (activity.fixed) return label(locale, "fixed")
  if (activity.priority === "core") return label(locale, "core")
  if (activity.priority === "strong") return label(locale, "strong")
  if (activity.priority === "recovery") return label(locale, "recovery")
  if (activity.priorityEvidenceStatus === "unknown") return locale === "ko" ? "우선순위 미확인" : "Priority unknown"
  return label(locale, "optional")
}

function activityChangeSummary(before: Activity, after: Activity, locale: Locale) {
  const changes: string[] = []
  if (JSON.stringify(before.openingWindow) !== JSON.stringify(after.openingWindow)) {
    const summary = (activity: Activity) => activity.openingWindow?.opens && activity.openingWindow.closes
      ? `${activity.openingWindow.opens}–${activity.openingWindow.closes} · ${activity.openingWindow.status}`
      : locale === "ko" ? "미확인" : "Unknown"
    changes.push(`${locale === "ko" ? "운영 시간" : "Opening hours"}: ${summary(before)} → ${summary(after)}`)
  }
  if (before.status !== after.status) changes.push(`${before.status} → ${after.status}`)
  if (before.targetStart !== after.targetStart || before.targetEnd !== after.targetEnd) changes.push(`${before.targetStart ?? "—"}–${before.targetEnd ?? "—"} → ${after.targetStart ?? "—"}–${after.targetEnd ?? "—"}`)
  if (before.title !== after.title) changes.push(`${before.title} → ${after.title}`)
  return changes.join(" · ") || (locale === "ko" ? "세부 정보 변경" : "Details updated")
}

function routeChangeSummary(before: RouteLeg, after: RouteLeg, locale: Locale) {
  const hadGeometry = before.segments.some((segment) => Boolean(segment.geometry && segment.geometry.length > 1))
  const hasGeometry = after.segments.some((segment) => Boolean(segment.geometry && segment.geometry.length > 1))
  if (after.reconnectRequired) return locale === "ko" ? "새 연결 경로 확인 필요" : "New connection needs routing"
  if (!hadGeometry && hasGeometry) return locale === "ko" ? "경로 형상 추가" : "Route geometry added"
  if (hadGeometry && !hasGeometry) return locale === "ko" ? "경로 형상 제거" : "Route geometry removed"
  if (before.segments.length !== after.segments.length) return locale === "ko" ? "구간 구성 변경" : "Segments changed"
  return locale === "ko" ? "경로 변경" : "Route updated"
}

function makeGtfsScheduleEvidence(candidate: GtfsRouteCandidate, sourceUrl: string, sourceName: string, observedAt: string, validUntil: string | null, status: EvidenceStatus, locale: Locale): Evidence[] {
  const originName = gtfsDisplayName(candidate.originName, candidate.originLocalName, candidate.originKoreanName, locale)
  const destinationName = gtfsDisplayName(candidate.destinationName, candidate.destinationLocalName, candidate.destinationKoreanName, locale)
  const facts = [
    ["departure", candidate.departure, "Scheduled departure"],
    ["arrival", candidate.arrival, "Scheduled arrival"],
    ["durationMinutes", candidate.durationMinutes, "Scheduled duration"],
    ["boardAt", candidate.originPlatform ? `${originName} · ${candidate.originPlatform}` : originName, "Boarding point"],
    ["exitAt", candidate.destinationPlatform ? `${destinationName} · ${candidate.destinationPlatform}` : destinationName, "Exit stop"],
  ] as const
  return facts.flatMap(([field, value, label]): Evidence[] => value === null ? [] : [{
    id: id(),
    field: `transport.schedule.${field}`,
    sourceUrl,
    sourceName,
    observedAt,
    validUntil,
    status,
    note: `${label} recorded from a static GTFS timetable for ${candidate.date}. This is not live service status.${validUntil ? ` Recheck after ${validUntil.slice(0, 10)}.` : " Recheck before travel."}`,
  }])
}

function tileCoordinate(longitude: number, latitude: number, zoom: number): [number, number] {
  const scale = 2 ** zoom
  const x = Math.max(0, Math.min(scale - 1, Math.floor(((longitude + 180) / 360) * scale)))
  const radians = latitude * Math.PI / 180
  const y = Math.max(0, Math.min(scale - 1, Math.floor(((1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2) * scale)))
  return [x, y]
}

function escapeAttribution(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;")
}

export default function App() {
  const { theme, setTheme } = useTheme()
  const [store, setStore] = useState<AppStore | null>(null)
  const [bootError, setBootError] = useState<string | null>(null)
  const [section, setSection] = useState<Section>("plan")
  const [sheet, setSheet] = useState<Sheet>("expanded")
  const [selectedDayId, setSelectedDayId] = useState<string | null>(null)
  const [selectedActivityId, setSelectedActivityId] = useState<string | null>(null)
  const [selectedLegId, setSelectedLegId] = useState<string | null>(null)
  const [selectedSegmentId, setSelectedSegmentId] = useState<string | null>(null)
  const [coordinatePickPlaceId, setCoordinatePickPlaceId] = useState<string | null>(null)
  const [pendingMapCoordinate, setPendingMapCoordinate] = useState<[number, number] | null>(null)
  const [mapCenter, setMapCenter] = useState<[number, number] | null>(null)
  const [inspectorOpen, setInspectorOpen] = useState(true)
  const [mapAllDates, setMapAllDates] = useState(false)
  const [mapVisibleDayFilter, setMapVisibleDayFilter] = useState<{ sourceKey: string; dayIds: string[] } | null>(null)
  const [mapComparisonScenarioId, setMapComparisonScenarioId] = useState<string | null>(null)
  const [onlineBasemap, setOnlineBasemap] = useState(false)
  const [playbackScope, setPlaybackScope] = useState<"day" | "trip">("day")
  const [scrubTime, setScrubTime] = useState(9 * 60)
  const [isTimePlaying, setIsTimePlaying] = useState(false)
  const playbackTimeRef = useRef(scrubTime)
  const playbackDaysRef = useRef<DayPlan[]>([])
  const [diffOpen, setDiffOpen] = useState(false)
  const [modal, setModal] = useState<Modal>(null)
  const [pendingSkip, setPendingSkip] = useState<string | null>(null)
  const [pendingReplace, setPendingReplace] = useState<string | null>(null)
  const [pendingAlternative, setPendingAlternative] = useState<string | null>(null)
  const [modalError, setModalError] = useState("")
  const [pendingMarkdownImport, setPendingMarkdownImport] = useState<PendingMarkdownImport | null>(null)
  const [pendingEncryptedBackup, setPendingEncryptedBackup] = useState<File | null>(null)
  const [isOnline, setIsOnline] = useState(navigator.onLine)
  const [isSaving, setIsSaving] = useState(false)
  const [appUpdateReady, setAppUpdateReady] = useState(false)
  const [offlineMapPack, setOfflineMapPack] = useState<OfflineMapPack | null>(null)
  const [damagedOfflineMapPack, setDamagedOfflineMapPack] = useState<OfflineMapPack | null>(null)
  const [mapPackStatus, setMapPackStatus] = useState("")
  const [focusOfflineMapSection, setFocusOfflineMapSection] = useState(false)
  const [morePanelReady, setMorePanelReady] = useState(false)
  const [isInstallingMapPack, setIsInstallingMapPack] = useState(false)
  const [isFamilySyncing, setIsFamilySyncing] = useState(false)
  const [search, setSearch] = useState("")
  const [toast, setToast] = useState("")
  const [routeProviderEndpoint, setRouteProviderEndpoint] = useState(() => {
    try { return window.localStorage.getItem(routeProviderStorageKey) ?? "" }
    catch { return "" }
  })
  const [routeLookup, setRouteLookup] = useState<RouteLookupState>(null)
  const [autoRefreshWalkRoutes, setAutoRefreshWalkRoutes] = useState(() => {
    try { return window.localStorage.getItem(autoRefreshWalkRoutesStorageKey) === "true" }
    catch { return false }
  })
  const [isDark, setIsDark] = useState(() => document.documentElement.classList.contains("dark"))
  const undoStack = useRef<AppStore[]>([])
  const undoPersistence = useRef(Promise.resolve())
  const storePersistence = useRef(Promise.resolve())
  const latestSaveRevision = useRef(0)
  const storeRef = useRef<AppStore | null>(null)
  const routeSelectionRef = useRef({ tripId: "", dayId: "", targetId: "" })
  const routeProviderEndpointRef = useRef(routeProviderEndpoint)
  const routeBatchInFlight = useRef(new Set<string>())
  const routeBatchQueue = useRef(new Map<string, RouteBatchScope[]>())
  const dragStart = useRef<number | null>(null)
  const importRef = useRef<HTMLInputElement>(null)
  const sourceFileRef = useRef<HTMLInputElement>(null)
  const toastTimer = useRef<number | undefined>(undefined)

  useEffect(() => {
    const handleAppUpdate = () => setAppUpdateReady(true)
    window.addEventListener("fieldtrip:app-update-ready", handleAppUpdate)
    return () => window.removeEventListener("fieldtrip:app-update-ready", handleAppUpdate)
  }, [])

  useEffect(() => {
    loadStore().then(async (initialStore) => {
      undoStack.current = await loadUndoHistory().catch(() => [])
      const initialTrip = initialStore.trips.find((trip) => trip.id === initialStore.activeTripId)
      const initialScenario = initialTrip?.scenarios.find((item) => item.id === initialTrip.activeScenarioId)
      const hasActivities = initialScenario?.days.some((day) => day.activities.length > 0) ?? false
      if (hasActivities && window.matchMedia("(max-width: 720px)").matches) {
        setSection("map")
        setSheet("compact")
      }
      storeRef.current = initialStore
      setStore(initialStore)
    }).catch((error: unknown) => setBootError(error instanceof Error ? error.message : "Unable to load local trip data."))
    loadOfflineMapPack().then((pack) => {
      setOfflineMapPack(pack)
    }).catch((error: unknown) => {
      setOfflineMapPack(null)
      if (error instanceof OfflineMapPackIntegrityError) {
        setDamagedOfflineMapPack(error.pack)
        setMapPackStatus(error.message)
      } else {
        setMapPackStatus("Saved offline map data could not be opened. Reinstall the map pack; your itinerary is intact.")
      }
    })
    const onOnline = () => setIsOnline(true)
    const onOffline = () => setIsOnline(false)
    window.addEventListener("online", onOnline)
    window.addEventListener("offline", onOffline)
    const observer = new MutationObserver(() => setIsDark(document.documentElement.classList.contains("dark")))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] })
    return () => {
      window.removeEventListener("online", onOnline)
      window.removeEventListener("offline", onOffline)
      observer.disconnect()
      window.clearTimeout(toastTimer.current)
    }
  }, [])

  useEffect(() => {
    if (section !== "more" || !damagedOfflineMapPack || !morePanelReady) return
    const frame = window.requestAnimationFrame(() => {
      document.querySelector<HTMLElement>('[data-testid="offline-map-recovery-details"]')?.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        block: "start",
      })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [section, damagedOfflineMapPack, morePanelReady])

  useEffect(() => {
    if (section !== "more" || !focusOfflineMapSection || !morePanelReady) return
    const frame = window.requestAnimationFrame(() => {
      document.querySelector<HTMLElement>('[data-testid="offline-map-section"]')?.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        block: "start",
      })
      setFocusOfflineMapSection(false)
    })
    return () => window.cancelAnimationFrame(frame)
  }, [section, focusOfflineMapSection, morePanelReady])

  const activeTrip = store?.trips.find((trip) => trip.id === store.activeTripId) ?? null
  const scenario = activeTrip?.scenarios.find((item) => item.id === activeTrip.activeScenarioId) ?? null
  const baselineScenario = activeTrip?.scenarios.find((item) => item.id === activeTrip.baseScenarioId) ?? null
  const comparisonChoices = activeTrip?.scenarios.filter((item) => item.id !== scenario?.id) ?? []
  const comparisonScenario = activeTrip?.scenarios.find((item) => item.id === mapComparisonScenarioId && item.id !== scenario?.id) ?? null
  const comparisonDays = comparisonScenario?.days
  const days = scenario?.days ?? emptyDays
  const selectedDay = days.find((day) => day.id === selectedDayId) ?? days[0] ?? null
  const daySourceKey = days.map((day) => day.id).join("|")
  const playbackDays = mapAllDates && mapVisibleDayFilter?.sourceKey === daySourceKey
    ? days.filter((day) => mapVisibleDayFilter.dayIds.includes(day.id))
    : days
  const playbackDayIdsKey = playbackDays.map((day) => day.id).join("|")
  const isTripPlayback = playbackScope === "trip" && mapAllDates && section !== "today" && playbackDays.length > 0
  const playbackMax = isTripPlayback ? Math.max(0, playbackDays.length * 1440 - 1) : 1439
  const playbackPosition = Math.min(playbackMax, scrubTime)
  const playbackDay = isTripPlayback ? playbackDays[Math.min(playbackDays.length - 1, Math.floor(playbackPosition / 1440))] ?? selectedDay : selectedDay
  const playbackMinute = isTripPlayback ? playbackPosition % 1440 : playbackPosition
  useEffect(() => { playbackDaysRef.current = playbackDays }, [playbackDays])
  useEffect(() => { playbackTimeRef.current = playbackPosition }, [playbackPosition])
  const selectedActivity = selectedDay?.activities.find((activity) => activity.id === selectedActivityId) ?? null
  const selectedPlace = activeTrip?.places.find((place) => place.id === selectedActivity?.placeId)
  const selectedLeg = selectedDay?.legs.find((leg) => leg.id === selectedLegId) ?? null
  const focusedSegmentId = selectedSegmentId && (
    Boolean(selectedDay?.legs.some((leg) => leg.id === selectedLegId && leg.segments.some((segment) => segment.id === selectedSegmentId)))
    || Boolean(selectedDay?.activities.some((activity) => activity.id === selectedActivityId && activity.segments?.some((segment) => segment.id === selectedSegmentId)))
  ) ? selectedSegmentId : null
  const activeDateIndex = Math.max(0, days.findIndex((day) => day.id === selectedDay?.id))
  const shownDays = mapAllDates ? days : []
  useEffect(() => {
    if (!isTimePlaying) return
    const interval = window.setInterval(() => {
      const next = Math.min(playbackMax, playbackTimeRef.current + 5)
      playbackTimeRef.current = next
      setScrubTime(next)
      const visiblePlaybackDays = playbackDaysRef.current
      const activePlaybackDay = isTripPlayback ? visiblePlaybackDays[Math.min(visiblePlaybackDays.length - 1, Math.floor(next / 1440))] ?? selectedDay : selectedDay
      const activeMinute = isTripPlayback ? next % 1440 : next
      if (activePlaybackDay) {
        if (isTripPlayback && activePlaybackDay.id !== selectedDay?.id) {
          setSelectedDayId(activePlaybackDay.id)
          setSelectedLegId(null)
          setInspectorOpen(false)
        }
        const timed = activePlaybackDay.activities.flatMap((activity) => activity.status !== "skipped" && activity.targetStart ? [{ activity, minute: Number(activity.targetStart.slice(0, 2)) * 60 + Number(activity.targetStart.slice(3, 5)) }] : [])
        const nearest = timed.sort((left, right) => Math.abs(left.minute - activeMinute) - Math.abs(right.minute - activeMinute))[0]
        if (nearest && nearest.activity.id !== selectedActivityId) {
          setSelectedActivityId(nearest.activity.id)
          setSelectedLegId(null)
        }
      }
      if (next >= playbackMax) setIsTimePlaying(false)
    }, 350)
    return () => window.clearInterval(interval)
  }, [isTimePlaying, isTripPlayback, playbackDayIdsKey, playbackMax, selectedDay, selectedActivityId])
  const schedule = selectedDay ? calculateDay(selectedDay) : { rows: [], issues: [] }
  const readinessFocusOrder: Record<string, number> = { planned_window_buffer_unknown: 0, last_departure_unknown: 1, last_departure_unverified: 1, transport_endpoint_mismatch: 2, reconnect_required: 2, route_unknown: 3 }
  const readinessIssues = [...schedule.issues].sort((left, right) => {
    const severityOrder = { blocking: 0, unknown: 1, warning: 2 }[left.severity] - { blocking: 0, unknown: 1, warning: 2 }[right.severity]
    return severityOrder || (readinessFocusOrder[left.code] ?? 10) - (readinessFocusOrder[right.code] ?? 10)
  })
  const readinessCounts = {
    blocking: schedule.issues.filter((issue) => issue.severity === "blocking").length,
    unknown: schedule.issues.filter((issue) => issue.severity === "unknown").length,
    warning: schedule.issues.filter((issue) => issue.severity === "warning").length,
  }
  const diff = activeTrip && scenario ? diffFromBaseline(activeTrip, scenario) : { added: [], removed: [], changed: [], routes: { added: [], removed: [], changed: [] } }
  const stopChangeCount = diff.added.length + diff.removed.length + diff.changed.length
  const routeChangeRows = [
    ...diff.routes.changed.map(({ baseline, current }) => ({
      key: `changed:${current.dayId}:${current.leg.id}`,
      day: current.dayLabel,
      label: current.leg.label,
      summary: routeChangeSummary(baseline.leg, current.leg, activeTrip?.locale ?? "en"),
    })),
    ...diff.routes.added.map((route) => ({
      key: `added:${route.dayId}:${route.leg.id}`,
      day: route.dayLabel,
      label: route.leg.label,
      summary: route.leg.reconnectRequired ? (activeTrip?.locale === "ko" ? "새 연결 경로 확인 필요" : "New connection needs routing") : (activeTrip?.locale === "ko" ? "경로 추가" : "Route added"),
    })),
    ...diff.routes.removed.map((route) => ({
      key: `removed:${route.dayId}:${route.leg.id}`,
      day: route.dayLabel,
      label: route.leg.label,
      summary: activeTrip?.locale === "ko" ? "경로 제거" : "Route removed",
    })),
  ]
  const routeChangeCount = routeChangeRows.length
  const visibleActivities = selectedDay?.activities.filter((activity) => !search || `${activity.title} ${activity.reason} ${activity.notes}`.toLowerCase().includes(search.toLowerCase())) ?? []
  const dropCandidates = selectedDay ? dropFirstActivities(selectedDay) : []
  const nextActivity = selectedDay?.activities.find((activity) => activity.status === "planned") ?? null
  const mapSelectedActivityId = section === "today"
    ? (selectedActivity?.status === "planned" ? selectedActivity.id : nextActivity?.id ?? null)
    : selectedActivityId
  const nextDirectionsUrl = activeTrip && nextActivity
    ? buildDirectionsUrl(nextActivity, activeTrip.places.find((place) => place.id === nextActivity.placeId), activeTrip, selectedDay.date)
    : null
  const knownTotals = activeTrip ? Object.entries(activeTrip.costs
    .filter((line) => line.amountMinor !== null && (line.status === "paid" || line.status === "booked"))
    .reduce<Record<string, number>>((totals, line) => {
      totals[line.currency] = (totals[line.currency] ?? 0) + line.amountMinor! * line.quantity
      return totals
    }, {})).map(([currency, amount]) => ({ currency, amount })) : []
  const unknownCostCount = activeTrip?.costs.filter((line) => line.amountMinor === null || (line.status !== "paid" && line.status !== "booked")).length ?? 0

  useEffect(() => {
    routeSelectionRef.current = { tripId: activeTrip?.id ?? "", dayId: selectedDay?.id ?? "", targetId: selectedLeg?.id ?? (selectedActivity?.transport || selectedActivity?.segments?.length ? selectedActivity.id : "") }
  }, [store, activeTrip?.id, selectedDay?.id, selectedLeg?.id, selectedActivity?.id, selectedActivity?.transport, selectedActivity?.segments])

  useEffect(() => {
    if (activeTrip?.locale) document.documentElement.lang = activeTrip.locale
  }, [activeTrip])

  const announce = (message: string) => {
    setToast(message)
    window.clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(""), 2300)
  }

  const clearToast = () => {
    window.clearTimeout(toastTimer.current)
    setToast("")
  }

  const selectJourneySegment = (segmentId: string, ownerDayId: string) => {
    const ownerDay = days.find((item) => item.id === ownerDayId)
    const ownerLeg = ownerDay?.legs.find((item) => item.segments.some((segment) => segment.id === segmentId))
    const ownerActivity = ownerLeg ? undefined : ownerDay?.activities.find((item) => item.segments?.some((segment) => segment.id === segmentId))
    const segment = ownerLeg?.segments.find((item) => item.id === segmentId) ?? ownerActivity?.segments?.find((item) => item.id === segmentId)
    if (!ownerDay || !segment) return

    setSelectedDayId(ownerDay.id)
    setSelectedLegId(ownerLeg?.id ?? null)
    setSelectedActivityId(ownerLeg ? ownerLeg.toActivityId : ownerActivity?.id ?? null)
    setSelectedSegmentId(segment.id)
    setInspectorOpen(true)
    setIsTimePlaying(false)

    const time = /^(\d{2}):(\d{2})$/u.exec(segment.departure ?? "")
    if (time && Number(time[1]) < 24 && Number(time[2]) < 60) {
      const minute = Number(time[1]) * 60 + Number(time[2])
      const playbackDayIndex = playbackDays.findIndex((item) => item.id === ownerDay.id)
      const position = isTripPlayback && playbackDayIndex >= 0 ? playbackDayIndex * 1440 + minute : minute
      playbackTimeRef.current = position
      setScrubTime(position)
    }
  }

  const navigateToSection = (nextSection: Section) => {
    setToast("")
    if (nextSection !== "map" && nextSection !== "plan") {
      setIsTimePlaying(false)
      if (playbackScope === "trip") {
        const minute = scrubTime % 1440
        playbackTimeRef.current = minute
        setScrubTime(minute)
        setPlaybackScope("day")
      }
    }
    if (nextSection === "today" || nextSection === "bookings" || nextSection === "more") {
      setSelectedActivityId(null)
      setSelectedLegId(null)
      setInspectorOpen(false)
    }
    setSection(nextSection)
  }

  const openOfflineMapTools = () => {
    setFocusOfflineMapSection(true)
    setSheet("full")
    navigateToSection("more")
  }

  const queueUndoPersistence = (operation: () => Promise<void>) => {
    const pending = undoPersistence.current.then(operation)
    undoPersistence.current = pending.catch(() => {
      announce("Undo history could not be saved. Your current trip is still saved on this device.")
    })
    return pending
  }

  const queueStorePersistence = (next: AppStore) => {
    const pending = storePersistence.current.catch(() => undefined).then(() => saveStore(next))
    storePersistence.current = pending
    return pending
  }

  const queueStoreReplacement = (next: AppStore) => {
    const pending = storePersistence.current.catch(() => undefined).then(() => replaceStore(next))
    storePersistence.current = pending
    return pending
  }

  const pushUndoState = (previous: AppStore) => {
    const snapshot = withoutPrivatePhotoAssets(previous)
    undoStack.current.push(snapshot)
    if (undoStack.current.length > 25) undoStack.current.shift()
    queueUndoPersistence(() => saveUndoSnapshot(snapshot))
  }

  const commit = (next: AppStore, recordUndo = true, previousStore?: AppStore) => {
    const previous = previousStore ?? storeRef.current ?? store
    if (recordUndo && previous) pushUndoState(previous)
    storeRef.current = next
    setStore(next)
    const revision = ++latestSaveRevision.current
    setIsSaving(true)
    queueStorePersistence(next).then(() => {
      if (revision === latestSaveRevision.current) setIsSaving(false)
    }).catch((error: unknown) => {
      if (revision === latestSaveRevision.current) setIsSaving(false)
      announce(error instanceof Error ? error.message : "Save failed. Export your trip before continuing.")
    })
  }

  const updateTrip = (edit: (trip: Trip) => void, recordUndo = true) => {
    const currentStore = storeRef.current ?? store
    if (!currentStore) return
    const next = cloneStore(currentStore)
    const trip = next.trips.find((item) => item.id === currentStore.activeTripId)
    if (!trip) return
    edit(trip)
    commit(next, recordUndo)
  }

  const requestWalkRouteBatch = async (tripId: string, scenarioId: string, scopes: RouteBatchScope[], limit = Number.MAX_SAFE_INTEGER): Promise<RouteBatchResult> => {
    if (!routeProviderEndpoint) return { saved: 0, failed: 0, blocked: 0, omitted: 0, message: "Configure a Valhalla endpoint in More before requesting routes." }
    const providerAtRequest = routeProviderEndpoint
    const initialStore = storeRef.current
    const initialTrip = initialStore?.trips.find((trip) => trip.id === tripId)
    const initialScenario = initialTrip?.scenarios.find((item) => item.id === scenarioId)
    if (!initialStore || !initialTrip || !initialScenario || initialTrip.activeScenarioId !== scenarioId) {
      return { saved: 0, failed: 0, blocked: 0, omitted: 0, message: "The selected trip or plan changed before route planning started." }
    }

    const eligible: RouteBatchWork[] = []
    let blocked = 0
    let needsReview = 0
    let omitted = 0
    let remainingLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : Number.MAX_SAFE_INTEGER
    for (const scope of scopes) {
      const day = initialScenario.days.find((item) => item.id === scope.dayId)
      if (!day) continue
      const plan = buildWalkRouteBatch(day, initialTrip.places, Number.MAX_SAFE_INTEGER)
      const allowedIds = scope.legIds ? new Set(scope.legIds) : null
      const scopedEligible = allowedIds ? plan.eligible.filter((item) => allowedIds.has(item.legId)) : plan.eligible
      const scopedBlocked = allowedIds ? plan.blocked.filter((item) => allowedIds.has(item.legId)) : plan.blocked
      blocked += scopedBlocked.length
      needsReview += scopedBlocked.filter((item) => item.reason === "needs_review").length
      const accepted = scopedEligible.slice(0, remainingLimit)
      eligible.push(...accepted.map((item) => ({ dayId: scope.dayId, item })))
      remainingLimit -= accepted.length
      omitted += scopedEligible.length - accepted.length
    }
    if (!eligible.length) {
      const coordinateBlockers = blocked - needsReview
      const blockers = [
        coordinateBlockers ? `${coordinateBlockers} still need endpoint coordinates` : "",
        needsReview ? `${needsReview} need route review` : "",
      ].filter(Boolean)
      const message = blockers.length
        ? `Walking references · ${blockers.join(" · ")}.`
        : "No unresolved walking connections are ready for a route request."
      return { saved: 0, failed: 0, blocked, omitted, message }
    }

    const succeeded: Array<RouteBatchWork & { route: Awaited<ReturnType<typeof requestRouteReference>> }> = []
    let failed = 0
    let cursor = 0
    let lastPublicRequestAt = 0
    const publicDemo = (() => {
      try { return /(^|\.)valhalla(?:\d+)?\.openstreetmap\.de$/i.test(new URL(routeProviderEndpoint).hostname) }
      catch { return false }
    })()
    await Promise.all(Array.from({ length: Math.min(publicDemo ? 1 : 3, eligible.length) }, async () => {
      while (cursor < eligible.length) {
        if (publicDemo && lastPublicRequestAt) {
          const wait = Math.max(0, 1100 - (Date.now() - lastPublicRequestAt))
          if (wait) await new Promise((resolve) => window.setTimeout(resolve, wait))
        }
        const work = eligible[cursor++]
        if (publicDemo) lastPublicRequestAt = Date.now()
        const { item } = work
        const controller = new AbortController()
        const timeout = window.setTimeout(() => controller.abort(), 20_000)
        try {
          const route = await requestRouteReference(
            routeProviderEndpoint,
            item.fromCoordinate,
            item.toCoordinate,
            "pedestrian",
            (input, init) => fetch(input, { ...init, signal: controller.signal }),
          )
          succeeded.push({ ...work, route })
        } catch {
          failed += 1
        } finally {
          window.clearTimeout(timeout)
        }
      }
    }))

    if (!succeeded.length) {
      const message = `${eligible.length} route request${eligible.length === 1 ? "" : "s"} failed. No itinerary routes were changed.`
      return { saved: 0, failed, blocked, omitted, message }
    }

    const latestStore = storeRef.current
    const latestTrip = latestStore?.trips.find((trip) => trip.id === tripId)
    const latestScenario = latestTrip?.scenarios.find((item) => item.id === scenarioId)
    if (routeProviderEndpointRef.current !== providerAtRequest) {
      return { saved: 0, failed: failed + succeeded.length, blocked, omitted, message: "Route results were discarded because the configured provider changed." }
    }
    if (!latestStore || !latestTrip || !latestScenario || latestStore.activeTripId !== tripId || latestTrip.activeScenarioId !== scenarioId) {
      const message = "Route results were discarded because the selected trip or plan changed."
      return { saved: 0, failed, blocked, omitted, message }
    }

    const nextStore = cloneStore(latestStore)
    const nextTrip = nextStore.trips.find((trip) => trip.id === tripId)!
    let working = nextTrip.scenarios.find((item) => item.id === scenarioId)!
    if (working.immutable) {
      working = createScenario(nextTrip, "Working plan")
      nextTrip.scenarios.push(working)
      nextTrip.activeScenarioId = working.id
    }
    let saved = 0
    for (const scope of scopes) {
      const day = working.days.find((candidate) => candidate.id === scope.dayId)
      if (!day) continue
      const currentPlan = buildWalkRouteBatch(day, nextTrip.places, Number.MAX_SAFE_INTEGER)
      const currentItems = new Map(currentPlan.eligible.map((item) => [item.workItemId, item]))
      for (const result of succeeded.filter((entry) => entry.dayId === scope.dayId)) {
        const currentItem = currentItems.get(result.item.workItemId)
        if (!currentItem || !isWalkRouteWorkItemCurrent(result.item, currentItem)) continue
        const reference = makeWalkReferenceSegment(result.item, result.route, nextTrip.locale)
        const target = result.item.target
        let activityId: string
        let before: unknown
        if (target.kind === "leg") {
          const leg = day.legs.find((item) => item.id === target.legId)
          if (!leg || routeLegRevision(leg) !== result.item.legRevision) continue
          const updated = replaceUnresolvedWalkGeometry(leg, reference)
          if (updated === leg) continue
          day.legs = day.legs.map((item) => item.id === leg.id ? updated : item)
          before = { geometryQuality: leg.geometryQuality, reconnectRequired: leg.reconnectRequired }
          activityId = leg.toActivityId
        } else if (target.kind === "leg-segment") {
          const leg = day.legs.find((item) => item.id === target.legId)
          const segment = leg?.segments.find((item) => item.id === target.segmentId)
          if (!leg || !segment || routeLegRevision(leg) !== result.item.legRevision) continue
          const updated = replaceUnresolvedWalkSegmentGeometry(leg, segment.id, reference)
          if (updated === leg) continue
          day.legs = day.legs.map((item) => item.id === leg.id ? updated : item)
          before = { geometryQuality: segment.geometryQuality, geometry: segment.geometry }
          activityId = leg.toActivityId
        } else {
          const activity = day.activities.find((item) => item.id === target.activityId)
          const segment = activity?.segments?.find((item) => item.id === target.segmentId)
          if (!activity || !segment || activitySegmentRouteRevision(activity, segment) !== result.item.legRevision) continue
          const updated = attachValhallaGeometryReference(segment, result.route, { fromPlaceId: result.item.fromPlaceId, toPlaceId: result.item.toPlaceId })
          activity.segments = activity.segments?.map((item) => item.id === segment.id ? updated : item)
          if (activity.transport) activity.transport.geometryQuality = "reference"
          before = { geometryQuality: segment.geometryQuality, geometry: segment.geometry }
          activityId = activity.id
        }
        saved += 1
        working.edits.push({
          id: id(), action: "evidence", activityId,
          before,
          after: { provider: "Valhalla", geometryQuality: "reference", geometryDirection: "forward", routeSegmentId: reference.id, routeSourceUrl: result.route.endpointUrl },
          at: new Date().toISOString(), reason: "Added an explicitly requested walking route reference.",
        })
      }
    }
    if (saved) commit(nextStore, true, latestStore)
    const uncommitted = succeeded.length - saved
    const details = [
      `${saved} saved`,
      failed ? `${failed} failed` : "",
      blocked > needsReview ? `${blocked - needsReview} need coordinates` : "",
      needsReview ? `${needsReview} need route review` : "",
      omitted ? `${omitted} left for another batch` : "",
      uncommitted ? `${uncommitted} discarded after endpoint changes` : "",
    ].filter(Boolean)
    const message = details.length ? `Walking references · ${details.join(" · ")}.` : "No walking routes were changed."
    return { saved, failed: failed + uncommitted, blocked, omitted, message }
  }

  const scheduleAffectedWalkRoutes = (previous: Scenario | null, next: Scenario, previousPlaces: Place[], nextPlaces: Place[], tripId: string) => {
    if (!autoRefreshWalkRoutes || !routeProviderEndpoint || !previous) return
    const jobs = newlyEligibleWalkRouteJobs(previous, next, previousPlaces, nextPlaces)
    if (!jobs.length) return
    const lockKey = `${tripId}:${next.id}`
    const queuedByDay = new Map((routeBatchQueue.current.get(lockKey) ?? []).map((scope) => [scope.dayId, scope]))
    for (const job of jobs) {
      const queued = queuedByDay.get(job.dayId)
      if (!queued) queuedByDay.set(job.dayId, job)
      else if (queued.legIds && job.legIds) queuedByDay.set(job.dayId, { dayId: job.dayId, legIds: [...new Set([...queued.legIds, ...job.legIds])] })
      else queuedByDay.set(job.dayId, { dayId: job.dayId })
    }
    routeBatchQueue.current.set(lockKey, [...queuedByDay.values()])
    if (routeBatchInFlight.current.has(lockKey)) return
    routeBatchInFlight.current.add(lockKey)
    void (async () => {
      try {
        while (routeBatchQueue.current.get(lockKey)?.length) {
          const scopes = routeBatchQueue.current.get(lockKey) ?? []
          routeBatchQueue.current.set(lockKey, [])
          const result = await requestWalkRouteBatch(tripId, next.id, scopes, Number.MAX_SAFE_INTEGER)
          if (result.saved || result.failed || result.blocked) announce(result.message)
        }
      } finally {
        routeBatchQueue.current.delete(lockKey)
        routeBatchInFlight.current.delete(lockKey)
      }
    })()
  }

  const buildSelectedWalkRoutes = async (dayId: string | null): Promise<string> => {
    const currentStore = storeRef.current
    const currentTrip = currentStore?.trips.find((trip) => trip.id === currentStore.activeTripId)
    const currentScenario = currentTrip?.scenarios.find((item) => item.id === currentTrip.activeScenarioId)
    if (!currentTrip || !currentScenario) return "Open a trip plan before building routes."
    if (routeBatchInFlight.current.has(`${currentTrip.id}:${currentScenario.id}`)) return "Automatic route refresh is already processing affected connections."
    const scopes = dayId ? [{ dayId }] : currentScenario.days.map((day) => ({ dayId: day.id }))
    const result = await requestWalkRouteBatch(currentTrip.id, currentScenario.id, scopes, Number.MAX_SAFE_INTEGER)
    return result.message
  }

  const addPrivatePhoto = (placeId: string, photo: TripPhoto) => {
    if (!activeTrip || !activeTrip.places.some((place) => place.id === placeId)) return false
    const photos = activeTrip.photos ?? []
    const allPhotoChars = store?.trips.reduce((total, trip) => total + (trip.photos ?? []).reduce((tripTotal, item) => tripTotal + item.dataUrl.length, 0), 0) ?? 0
    if (photos.length >= 8 || photos.reduce((total, item) => total + item.dataUrl.length, 0) + photo.dataUrl.length > 6_000_000 || allPhotoChars + photo.dataUrl.length > 6_000_000) return false
    updateTrip((trip) => {
      const place = trip.places.find((item) => item.id === placeId)
      if (!place) return
      place.photoIds = [...new Set([...place.photoIds, photo.id])]
      trip.photos = [...(trip.photos ?? []), photo]
    }, false)
    announce(activeTrip.locale === "ko" ? "사진이 이 기기에 저장되었습니다." : "Photo saved on this device.")
    return true
  }

  const removePrivatePhoto = (placeId: string, photoId: string) => {
    if (!activeTrip) return false
    const stored = activeTrip.photos?.some((photo) => photo.id === photoId)
    if (!stored) return false
    updateTrip((trip) => {
      const place = trip.places.find((item) => item.id === placeId)
      if (!place) return
      place.photoIds = place.photoIds.filter((id) => id !== photoId)
      trip.photos = (trip.photos ?? []).filter((photo) => photo.id !== photoId)
    }, false)
    announce(activeTrip.locale === "ko" ? "사진을 제거했습니다." : "Photo removed.")
    return true
  }

  const changeScenario = (edit: (scenario: Scenario) => Scenario | void, reason: string, editTrip?: (trip: Trip) => void) => {
    const currentStore = storeRef.current ?? store
    if (!currentStore) return
    const next = cloneStore(currentStore)
    const trip = next.trips.find((item) => item.id === currentStore.activeTripId)
    const previousTrip = currentStore.trips.find((item) => item.id === currentStore.activeTripId)
    if (!trip || !previousTrip) return
    let working = trip.scenarios.find((item) => item.id === trip.activeScenarioId)
    if (!working) return
    const previousWorking = structuredClone(working)
    if (working.immutable) {
      working = createScenario(trip, "Working plan")
      trip.scenarios.push(working)
      trip.activeScenarioId = working.id
    }
    const result = edit(working)
    if (result) working = result
    const index = trip.scenarios.findIndex((item) => item.id === working?.id)
    if (index >= 0) trip.scenarios[index] = working
    editTrip?.(trip)
    commit(next)
    scheduleAffectedWalkRoutes(previousWorking, working, previousTrip.places, trip.places, trip.id)
    if (reason) announce(reason)
  }

  const saveOpeningHours = (activityId: string, values: OpeningHoursInput) => {
    if (!store || !activeTrip) return false
    const sourceUrl = values.sourceUrl.trim()
    if (sourceUrl) {
      try {
        if (new URL(sourceUrl).protocol !== "https:") return false
      } catch { return false }
    }
    if (values.status === "verified" && (!values.opens || !values.closes || !sourceUrl || !values.checkedOn)) return false
    if (values.checkedOn && values.validUntil && values.validUntil < values.checkedOn) return false
    const next = cloneStore(store)
    const trip = next.trips.find((item) => item.id === activeTrip.id)
    if (!trip) return false
    let working = trip.scenarios.find((item) => item.id === trip.activeScenarioId)
    if (!working) return false
    if (working.immutable) {
      working = createScenario(trip, "Working plan")
      trip.scenarios.push(working)
      trip.activeScenarioId = working.id
    }
    const activity = working.days.flatMap((day) => day.activities).find((item) => item.id === activityId)
    if (!activity) return false
    const before = structuredClone(activity.openingWindow)
    const openingWindow = { opens: values.opens || null, closes: values.closes || null, status: values.status, validUntil: values.validUntil || null }
    const evidence: Evidence = {
      id: `opening-hours:${id()}`, field: "opening_hours", sourceUrl: sourceUrl || null,
      sourceName: sourceUrl ? new URL(sourceUrl).hostname : null,
      observedAt: values.checkedOn ? `${values.checkedOn}T12:00:00.000Z` : null,
      validUntil: values.validUntil ? `${values.validUntil}T12:00:00.000Z` : null,
      status: values.status,
      note: values.status === "verified" ? "Manually recorded from the cited source; recheck before visiting." : "Opening hours recorded with the selected evidence status.",
    }
    activity.openingWindow = openingWindow
    activity.evidenceIds = [...(activity.evidenceIds ?? []).filter((existingId) => trip.evidence.find((item) => item.id === existingId)?.field !== "opening_hours"), evidence.id]
    trip.evidence.push(evidence)
    working.edits.push({ id: id(), action: "evidence", activityId, before, after: openingWindow, at: new Date().toISOString(), reason: "Updated sourced opening hours." })
    commit(next)
    announce("Opening hours and source saved to this scenario.")
    return true
  }

  const saveOperatorSchedule = (dayId: string, activityId: string, values: OperatorScheduleInput) => {
    if (!store || !activeTrip) return false
    const result = buildOperatorSchedule(values)
    if (!result.ok) return false
    const next = cloneStore(store)
    const trip = next.trips.find((item) => item.id === activeTrip.id)
    if (!trip) return false
    let working = trip.scenarios.find((item) => item.id === trip.activeScenarioId)
    if (!working) return false
    if (working.immutable) {
      working = createScenario(trip, "Working plan")
      trip.scenarios.push(working)
      trip.activeScenarioId = working.id
    }
    const day = working.days.find((item) => item.id === dayId)
    const activity = day?.activities.find((item) => item.id === activityId)
    if (!activity?.transport) return false

    const scheduleFields = new Set(result.evidence.map((item) => item.field))
    const before = structuredClone(activity.transport.operatorSchedule ?? null)
    activity.transport.operatorSchedule = result.schedule
    activity.evidenceIds = [...(activity.evidenceIds ?? []).filter((existingId) => {
      const fact = trip.evidence.find((item) => item.id === existingId)
      return !fact || !scheduleFields.has(fact.field)
    }), ...result.evidence.map((item) => item.id)]
    trip.evidence.push(...result.evidence)
    working.edits.push({
      id: id(), action: "evidence", activityId, before, after: result.schedule, at: new Date().toISOString(),
      reason: "Updated field-level operator timetable facts; route geometry and live status were not changed.",
    })
    commit(next)
    announce("Operator timetable facts saved to this scenario. Route geometry remains unchanged.")
    return true
  }

  const saveFamilyAccess = (placeId: string, field: FamilyAccessField, values: FamilyAccessInput) => {
    if (!store || !activeTrip) return false
    const sourceUrl = values.sourceUrl.trim()
    if (sourceUrl) {
      try { if (new URL(sourceUrl).protocol !== "https:") return false }
      catch { return false }
    }
    if (values.status === "verified" && (!values.value.trim() || !sourceUrl || !values.checkedOn)) return false
    if (values.checkedOn && values.validUntil && values.validUntil < values.checkedOn) return false
    let saved = false
    const evidence: Evidence = {
      id: `family-access:${id()}`, field: `familyAccess.${field}`, sourceUrl: sourceUrl || null,
      sourceName: sourceUrl ? new URL(sourceUrl).hostname : null,
      observedAt: values.checkedOn ? `${values.checkedOn}T12:00:00.000Z` : null,
      validUntil: values.validUntil ? `${values.validUntil}T12:00:00.000Z` : null,
      status: values.status,
      note: values.status === "verified" ? "Manually recorded from the cited source; recheck before travel." : "Family access note saved with the selected evidence status.",
    }
    updateTrip((trip) => {
      const place = trip.places.find((item) => item.id === placeId)
      if (!place) return
      place.familyAccess[field] = values.value.trim() || null
      place.evidence = [...place.evidence.filter((item) => item.field !== evidence.field), evidence]
      trip.evidence.push(evidence)
      saved = true
    })
    if (saved) announce("Family access fact and evidence saved on this device.")
    return saved
  }

  const savePlaceCoordinate = (placeId: string, values: PlaceCoordinateInput) => {
    const currentStore = storeRef.current ?? store
    const targetTrip = currentStore?.trips.find((item) => item.id === currentStore.activeTripId)
    if (!currentStore || !targetTrip || typeof values.longitude !== "string" || typeof values.latitude !== "string") return false
    const longitudeText = values.longitude.trim()
    const latitudeText = values.latitude.trim()
    if (Boolean(longitudeText) !== Boolean(latitudeText)) return false
    let coordinate: Place["coordinate"] = null
    if (longitudeText && latitudeText) {
      if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(longitudeText) || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(latitudeText)) return false
      const longitude = Number(longitudeText)
      const latitude = Number(latitudeText)
      if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180 || !Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !values.kind) return false
      coordinate = [longitude, latitude]
    }
    const sourceUrl = values.sourceUrl.trim()
    if (sourceUrl) {
      try {
        const source = new URL(sourceUrl)
        if (source.protocol !== "https:" || source.username || source.password) return false
      } catch { return false }
    }
    if (values.status === "verified" && (!coordinate || !values.kind || !sourceUrl || !values.checkedOn)) return false
    if (values.checkedOn && !/^\d{4}-\d{2}-\d{2}$/.test(values.checkedOn)) return false
    if (values.validUntil && !/^\d{4}-\d{2}-\d{2}$/.test(values.validUntil)) return false
    if (values.checkedOn && values.validUntil && values.validUntil < values.checkedOn) return false
    let saved = false
    let coordinateChanged = false
    const previousScenario = targetTrip.scenarios.find((item) => item.id === targetTrip.activeScenarioId) ?? null
    updateTrip((trip) => {
      const place = trip.places.find((item) => item.id === placeId)
      if (!place) return
      const kindLabel = values.kind === "venue_entrance" ? "venue entrance" : values.kind === "facility_proxy" ? "facility point" : values.kind === "representative_point" ? "representative point" : "unknown point"
      const note = coordinate
        ? values.evidenceNote ?? `${kindLabel} coordinate saved with ${values.status} status.${values.kind === "venue_entrance" && values.status === "verified" ? " The cited source identifies this entrance; recheck before visiting." : " This point is not confirmed as a venue entrance."}`
        : "Active map coordinate removed; the earlier evidence remains in the trip history."
      const evidence: Evidence = {
        id: `coordinate:${id()}`, field: "coordinate", sourceUrl: sourceUrl || null,
        sourceName: sourceUrl ? new URL(sourceUrl).hostname : null,
        observedAt: values.checkedOn ? `${values.checkedOn}T12:00:00.000Z` : null,
        validUntil: values.validUntil ? `${values.validUntil}T12:00:00.000Z` : null,
        status: coordinate ? values.status : "unknown",
        note,
      }
      const revisedPlace = {
        ...place,
        coordinate,
        coordinateKind: coordinate ? values.kind || null : null,
        evidence: [...place.evidence.filter((item) => item.field !== "coordinate"), evidence],
      }
      coordinateChanged = placeCoordinateRevision(place) !== placeCoordinateRevision(revisedPlace)
      place.coordinate = coordinate
      place.coordinateKind = coordinate ? values.kind || null : null
      place.evidence = revisedPlace.evidence
      trip.evidence.push(evidence)
      if (coordinateChanged) {
        const activeScenario = trip.scenarios.find((scenario) => scenario.id === trip.activeScenarioId)
        if (activeScenario?.immutable) {
          const working = createScenario(trip, "Working plan")
          trip.scenarios.push(working)
          trip.activeScenarioId = working.id
        }
        trip.scenarios = trip.scenarios.map((scenario) => scenario.immutable ? scenario : invalidateRoutesForPlaceCoordinateChange(scenario, placeId))
      }
      saved = true
    })
    if (saved && coordinateChanged && previousScenario) {
      const latestTrip = storeRef.current?.trips.find((item) => item.id === targetTrip.id)
      const latestScenario = latestTrip?.scenarios.find((item) => item.id === latestTrip.activeScenarioId)
      if (latestTrip && latestScenario) scheduleAffectedWalkRoutes(previousScenario, latestScenario, targetTrip.places, latestTrip.places, targetTrip.id)
    }
    if (saved && !values.evidenceNote) announce(targetTrip.locale === "ko" ? "장소 좌표와 근거를 이 기기에 저장했습니다." : "Place coordinate and evidence saved on this device.")
    return saved
  }

  const beginCoordinatePick = (placeId: string) => {
    setCoordinatePickPlaceId(placeId)
    setPendingMapCoordinate(null)
    navigateToSection("map")
    setSheet("compact")
    setInspectorOpen(false)
    window.clearTimeout(toastTimer.current)
    setToast("")
  }

  const savePickedCoordinate = () => {
    if (!coordinatePickPlaceId || !pendingMapCoordinate) return
    const [longitude, latitude] = pendingMapCoordinate
    const sourceUrl = onlineBasemap
      ? `https://www.openstreetmap.org/?mlat=${latitude.toFixed(6)}&mlon=${longitude.toFixed(6)}#map=17/${latitude.toFixed(6)}/${longitude.toFixed(6)}`
      : ""
    const saved = savePlaceCoordinate(coordinatePickPlaceId, {
      longitude: longitude.toFixed(6),
      latitude: latitude.toFixed(6),
      kind: "representative_point",
      status: "estimate",
      sourceUrl,
      checkedOn: new Date().toISOString().slice(0, 10),
      validUntil: "",
      evidenceNote: "Placed by the user on a map as an estimate. This representative point is not checked against an official venue source and is not confirmed as an entrance.",
    })
    if (!saved) {
      announce("The map point could not be saved.")
      return
    }
    setCoordinatePickPlaceId(null)
    setPendingMapCoordinate(null)
    navigateToSection("plan")
    setSheet("expanded")
    setInspectorOpen(true)
  }

  const saveRouteProviderEndpoint = (value: string) => {
    const input = value.trim()
    if (!input) {
      try { window.localStorage.removeItem(routeProviderStorageKey) }
      catch { return "This browser could not update its local settings." }
      setRouteProviderEndpoint("")
      routeProviderEndpointRef.current = ""
      return null
    }
    let endpoint: string
    try { endpoint = routeProviderUrl(input) }
    catch (error) { return error instanceof Error ? error.message : "Enter a valid route endpoint." }
    try { window.localStorage.setItem(routeProviderStorageKey, endpoint) }
    catch { return "This browser could not save the endpoint locally." }
    setRouteProviderEndpoint(endpoint)
    routeProviderEndpointRef.current = endpoint
    announce("Route provider saved on this device. No route has been requested.")
    return null
  }

  const saveAutoRefreshWalkRoutePreference = (enabled: boolean) => {
    try { window.localStorage.setItem(autoRefreshWalkRoutesStorageKey, String(enabled)) }
    catch { announce("This browser could not save the local route preference."); return }
    setAutoRefreshWalkRoutes(enabled)
    announce(enabled ? "Affected walking routes will refresh after plan changes." : "Automatic walking route refresh is off.")
  }

  const saveResolvedPlaceCandidates = (tripId: string, selections: Array<{ placeId: string; expectedRevision: string; candidate: PlaceResolutionCandidate }>) => {
    const currentStore = storeRef.current
    const currentTrip = currentStore?.trips.find((item) => item.id === tripId)
    if (!currentStore || currentStore.activeTripId !== tripId || !currentTrip || !selections.length) return []
    const nextStore = cloneStore(currentStore)
    const nextTrip = nextStore.trips.find((item) => item.id === tripId)
    if (!nextTrip) return []
    const previousScenario = nextTrip.scenarios.find((scenario) => scenario.id === nextTrip.activeScenarioId) ?? null
    const selectedPlaceIds = new Set((previousScenario?.days ?? []).flatMap((day) => day.activities
      .filter((activity) => activity.status !== "skipped" && activity.placeId)
      .map((activity) => activity.placeId!)))
    const observedAt = new Date().toISOString()
    const savedPlaceIds: string[] = []
    const seenPlaceIds = new Set<string>()
    for (const selection of selections) {
      if (seenPlaceIds.has(selection.placeId)) continue
      seenPlaceIds.add(selection.placeId)
      const place = nextTrip.places.find((item) => item.id === selection.placeId)
      const { candidate } = selection
      const sourceFiles = [...(nextTrip.legacySource?.files ?? []), ...(nextTrip.sourceBundles ?? []).flatMap((bundle) => bundle.files)]
      const attachedReference = candidate.sourceKind === "openstreetmap"
        || sourceFiles.some((file) => file.file === candidate.referenceFile && file.sha256.toLowerCase() === candidate.referenceSha256?.toLowerCase())
      if (!place || place.coordinate || (isUnselectedLodgingPlace(place) && !selectedPlaceIds.has(place.id)) || placeResolutionRevision(place) !== selection.expectedRevision
        || !attachedReference || !isValidPlaceResolutionCandidate(candidate)
        || !Number.isFinite(candidate.coordinate[0]) || candidate.coordinate[0] < -180 || candidate.coordinate[0] > 180
        || !Number.isFinite(candidate.coordinate[1]) || candidate.coordinate[1] < -90 || candidate.coordinate[1] > 90) continue
      const evidence: Evidence = {
        id: `coordinate:${id()}`, field: "coordinate", sourceUrl: candidate.sourceUrl, sourceName: candidate.sourceKind === "openstreetmap" ? "OpenStreetMap place resolution candidate" : `Attached GeoJSON reference · ${candidate.sourceName ?? candidate.referenceFile}`,
        observedAt, validUntil: null, status: "unverified",
        note: `Selected place match: ${candidate.displayName}. ${candidate.sourceKind === "local_reference" ? `Imported from ${candidate.referenceFile} (SHA-256 ${candidate.referenceSha256}). ` : ""}${candidate.sourceNote ? `Source note (unverified): ${candidate.sourceNote} ` : ""}Unverified representative point; this does not confirm a venue entrance, route, schedule, winter path or family access.`,
      }
      const addressEvidence: Evidence | null = !place.address && candidate.address ? {
        id: `address:${id()}`, field: "address", sourceUrl: candidate.sourceUrl,
        sourceName: candidate.sourceKind === "openstreetmap" ? "OpenStreetMap place resolution candidate" : `Attached GeoJSON reference · ${candidate.sourceName ?? candidate.referenceFile}`,
        observedAt, validUntil: null, status: "unverified",
        note: `Address copied from the selected place source: ${candidate.address}. It remains unverified.`,
      } : null
      if (!place.address && candidate.address) place.address = candidate.address
      place.coordinate = [...candidate.coordinate]
      place.coordinateKind = "representative_point"
      place.evidence = [...place.evidence.filter((item) => item.field !== "coordinate"), evidence, ...(addressEvidence ? [addressEvidence] : [])]
      nextTrip.evidence.push(evidence, ...(addressEvidence ? [addressEvidence] : []))
      savedPlaceIds.push(place.id)
    }
    if (!savedPlaceIds.length) return []
    const activeScenario = nextTrip.scenarios.find((scenario) => scenario.id === nextTrip.activeScenarioId)
    if (activeScenario?.immutable) {
      const working = createScenario(nextTrip, "Working plan")
      nextTrip.scenarios.push(working)
      nextTrip.activeScenarioId = working.id
    }
    nextTrip.scenarios = nextTrip.scenarios.map((scenario) => savedPlaceIds.reduce(
      (current, placeId) => current.immutable ? current : invalidateRoutesForPlaceCoordinateChange(current, placeId),
      scenario,
    ))
    commit(nextStore, true, currentStore)
    const latestTrip = storeRef.current?.trips.find((item) => item.id === tripId)
    const latestScenario = latestTrip?.scenarios.find((item) => item.id === latestTrip.activeScenarioId)
    if (latestTrip && latestScenario && previousScenario) {
      scheduleAffectedWalkRoutes(previousScenario, latestScenario, currentTrip.places, latestTrip.places, tripId)
    }
    announce(`${savedPlaceIds.length} place match${savedPlaceIds.length === 1 ? "" : "es"} saved as unverified representative points.`)
    return savedPlaceIds
  }

  const importLocalRouteReferences = async (file: File) => {
    if (!store || !activeTrip) throw new Error("Open the trip that should receive these route references first.")
    if (file.size > 20_000_000) throw new Error("Route reference package exceeds the 20 MB import limit.")
    const storeAtRead = store
    const tripIdAtRead = activeTrip.id
    const bundle = parseLocalRouteReferencePackage(await file.text())
    if (storeRef.current !== storeAtRead || activeTrip.id !== tripIdAtRead) throw new Error("The active trip changed while the file was being checked. Select the intended trip and import again.")
    const activeScenario = activeTrip.scenarios.find((item) => item.id === activeTrip.activeScenarioId)
    if (!activeScenario) throw new Error("The active scenario could not be found.")
    const preview = applyLocalRouteReferencePackage({ ...structuredClone(activeScenario), immutable: false }, bundle, activeTrip.places)
    if (preview.added + preview.updated + preview.schematicAdded + preview.guidanceAdded + preview.guidanceUpdated + preview.routeDetailsAdded === 0) {
      const outcomes = [
        preview.alreadyApplied ? `${preview.alreadyApplied} already applied` : "",
        preview.protected ? `${preview.protected} existing routes protected` : "",
          preview.geometryRejected ? `${preview.geometryRejected} route shape${preview.geometryRejected === 1 ? "" : "s"} withheld because the trace does not reach the sourced journey endpoints` : "",
        preview.unmatched ? `${preview.unmatched} unmatched` : "",
      ].filter(Boolean)
      return outcomes.length ? `No changes. ${outcomes.join(" · ")}.` : "No matching route references were found; the trip was not changed."
    }

    let applied = preview
    changeScenario((working) => {
      applied = applyLocalRouteReferencePackage(working, bundle, activeTrip.places)
      return applied.scenario
    }, "")
    const announcement = [
      `${applied.added + applied.updated} local route reference shape${applied.added + applied.updated === 1 ? "" : "s"} added or refreshed`,
      applied.schematicAdded ? `${applied.schematicAdded} dotted schematic connector${applied.schematicAdded === 1 ? "" : "s"} added; actual transit path unknown` : "",
      applied.guidanceAdded ? `${applied.guidanceAdded} operator guidance record${applied.guidanceAdded === 1 ? "" : "s"} added` : "",
      applied.guidanceUpdated ? `${applied.guidanceUpdated} operator guidance record${applied.guidanceUpdated === 1 ? "" : "s"} refreshed` : "",
      applied.routeDetailsAdded ? `${applied.routeDetailsAdded} sourced route detail${applied.routeDetailsAdded === 1 ? "" : "s"} added` : "",
      applied.geometryRejected ? `${applied.geometryRejected} route shape${applied.geometryRejected === 1 ? "" : "s"} withheld because the trace does not reach the sourced journey endpoints` : "",
    ].filter(Boolean)
    announce(`${announcement.join("; ")} in a working scenario. Baseline and timetable facts are unchanged.`)
    const outcomes = [
      `${applied.added} added`,
      applied.updated ? `${applied.updated} refreshed` : "",
      applied.schematicAdded ? `${applied.schematicAdded} dotted schematic connector${applied.schematicAdded === 1 ? "" : "s"} added · actual transit path unknown` : "",
      applied.guidanceAdded ? `${applied.guidanceAdded} operator guidance record${applied.guidanceAdded === 1 ? "" : "s"} added` : "",
      applied.guidanceUpdated ? `${applied.guidanceUpdated} operator guidance record${applied.guidanceUpdated === 1 ? "" : "s"} refreshed` : "",
      applied.routeDetailsAdded ? `${applied.routeDetailsAdded} sourced route detail${applied.routeDetailsAdded === 1 ? "" : "s"} added` : "",
      applied.geometryRejected ? `${applied.geometryRejected} route shape${applied.geometryRejected === 1 ? "" : "s"} withheld because the trace does not reach the sourced journey endpoints` : "",
      applied.alreadyApplied ? `${applied.alreadyApplied} already applied` : "",
      applied.protected ? `${applied.protected} existing routes protected` : "",
      applied.unmatched ? `${applied.unmatched} unmatched` : "",
    ].filter(Boolean)
    return `Local OSM references · ${outcomes.join(" · ")}. Transit service, departure times and access remain unverified.`
  }

  const requestSelectedRouteReference = async (target: RouteReferenceTarget, model: ValhallaTravelModel) => {
    if (!activeTrip || !selectedDay || !store) return
    const targetId = target.kind === "segment" || target.kind === "activity-segment" ? target.segment.id : target.kind === "leg" ? target.leg.id : target.activity.id
    if (!routeProviderEndpoint) {
      setRouteLookup({ targetId, status: "error", message: "Configure a Valhalla endpoint in More before requesting a route." })
      return
    }
    const leg = target.kind === "segment" || target.kind === "leg" ? target.leg : null
    const activityTarget = target.kind === "activity" || target.kind === "activity-segment" ? target.activity : null
    const fromActivity = leg ? selectedDay.activities.find((activity) => activity.id === leg.fromActivityId) : null
    const toActivity = leg ? selectedDay.activities.find((activity) => activity.id === leg.toActivityId) : null
    const singleSegmentFallback = target.kind === "segment" ? target.leg.segments.length === 1 : target.kind === "activity-segment" && (target.activity.segments?.length ?? 0) === 1
    const initialLegEndpoints = leg ? routeLegPlaceEndpoints(leg, fromActivity?.placeId, toActivity?.placeId) : null
    const fromPlaceId = target.kind === "segment"
      ? target.segment.fromPlaceId ?? (singleSegmentFallback ? fromActivity?.placeId : null) ?? null
      : target.kind === "activity-segment"
        ? target.segment.fromPlaceId ?? (singleSegmentFallback ? target.activity.transport?.fromPlaceId : null) ?? null
        : target.kind === "leg" ? initialLegEndpoints?.fromPlaceId ?? null : target.activity.transport?.fromPlaceId ?? null
    const toPlaceId = target.kind === "segment"
      ? target.segment.toPlaceId ?? (singleSegmentFallback ? toActivity?.placeId : null) ?? null
      : target.kind === "activity-segment"
        ? target.segment.toPlaceId ?? (singleSegmentFallback ? target.activity.transport?.toPlaceId : null) ?? null
        : target.kind === "leg" ? initialLegEndpoints?.toPlaceId ?? null : target.activity.transport?.toPlaceId ?? null
    const fromPlace = activeTrip.places.find((place) => place.id === fromPlaceId)
    const toPlace = activeTrip.places.find((place) => place.id === toPlaceId)
    if (!fromPlace?.coordinate || !toPlace?.coordinate) {
      setRouteLookup({ targetId, status: "error", message: "Both stops need sourced coordinates before a route can be requested." })
      return
    }

    const tripId = activeTrip.id
    const dayId = selectedDay.id
    const storeAtRequest = store
    const scenarioId = activeTrip.activeScenarioId
    const routeLegAtRequest = leg ? routeLegRevision(leg) : null
    const activityAtRequest = activityTarget ? JSON.stringify(activityTarget) : null
    const fromRevisionAtRequest = placeCoordinateRevision(fromPlace)
    const toRevisionAtRequest = placeCoordinateRevision(toPlace)
    const providerAtRequest = routeProviderEndpoint
    const selectedAtRequest = { tripId, dayId, targetId: target.kind === "segment" ? target.leg.id : activityTarget?.id ?? targetId }
    setRouteLookup({ targetId, status: "loading", message: "Requesting route reference…" })
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 20_000)
    try {
      const result = await requestRouteReference(routeProviderEndpoint, fromPlace.coordinate, toPlace.coordinate, model, (input, init) => fetch(input, { ...init, signal: controller.signal }))
      const currentSelection = routeSelectionRef.current
      const latestStore = storeRef.current
      const latestTrip = latestStore?.trips.find((trip) => trip.id === tripId)
      const latestScenario = latestTrip?.scenarios.find((scenario) => scenario.id === scenarioId)
      const latestDay = latestScenario?.days.find((item) => item.id === dayId)
      const latestLeg = leg ? latestDay?.legs.find((item) => item.id === leg.id) : null
      const latestSegment = target.kind === "segment" ? latestLeg?.segments.find((item) => item.id === target.segment.id)
        : target.kind === "activity-segment" ? latestDay?.activities.find((item) => item.id === target.activity.id)?.segments?.find((item) => item.id === target.segment.id) : null
      const latestActivity = activityTarget ? latestDay?.activities.find((item) => item.id === activityTarget.id) : null
      const latestFromActivity = latestLeg ? latestDay?.activities.find((item) => item.id === latestLeg.fromActivityId) : null
      const latestToActivity = latestLeg ? latestDay?.activities.find((item) => item.id === latestLeg.toActivityId) : null
      const latestLegEndpoints = latestLeg ? routeLegPlaceEndpoints(latestLeg, latestFromActivity?.placeId, latestToActivity?.placeId) : null
      const latestFromId = target.kind === "segment"
        ? latestSegment?.fromPlaceId ?? (singleSegmentFallback ? latestFromActivity?.placeId : null) ?? null
        : target.kind === "activity-segment"
          ? latestSegment?.fromPlaceId ?? (singleSegmentFallback ? latestActivity?.transport?.fromPlaceId : null) ?? null
          : target.kind === "leg" ? latestLegEndpoints?.fromPlaceId ?? null : latestActivity?.transport?.fromPlaceId ?? null
      const latestToId = target.kind === "segment"
        ? latestSegment?.toPlaceId ?? (singleSegmentFallback ? latestToActivity?.placeId : null) ?? null
        : target.kind === "activity-segment"
          ? latestSegment?.toPlaceId ?? (singleSegmentFallback ? latestActivity?.transport?.toPlaceId : null) ?? null
          : target.kind === "leg" ? latestLegEndpoints?.toPlaceId ?? null : latestActivity?.transport?.toPlaceId ?? null
      const latestFromPlace = latestTrip?.places.find((place) => place.id === latestFromId)
      const latestToPlace = latestTrip?.places.find((place) => place.id === latestToId)
      const requestIsCurrent = storeRef.current === storeAtRequest
        && latestStore?.activeTripId === tripId
        && latestTrip?.activeScenarioId === scenarioId
        && routeProviderEndpointRef.current === providerAtRequest
        && currentSelection.tripId === selectedAtRequest.tripId
        && currentSelection.dayId === selectedAtRequest.dayId
        && currentSelection.targetId === selectedAtRequest.targetId
        && latestFromId === fromPlaceId && latestToId === toPlaceId
        && latestFromPlace && latestToPlace
        && placeCoordinateRevision(latestFromPlace) === fromRevisionAtRequest
        && placeCoordinateRevision(latestToPlace) === toRevisionAtRequest
        && JSON.stringify(latestFromPlace.coordinate) === JSON.stringify(fromPlace.coordinate)
        && JSON.stringify(latestToPlace.coordinate) === JSON.stringify(toPlace.coordinate)
        && (routeLegAtRequest === null || (latestLeg && routeLegRevision(latestLeg) === routeLegAtRequest))
        && (activityAtRequest === null || (latestActivity && JSON.stringify(latestActivity) === activityAtRequest))
      if (!requestIsCurrent) {
        setRouteLookup(null)
        announce("Route result discarded because the selected trip or route changed.")
        return
      }

      const segmentMode: TransportMode = model === "pedestrian" ? "walk" : model === "auto" ? "drive" : model === "bicycle" ? "bike" : "unknown"
      const segmentKind: Segment["kind"] = model === "pedestrian" ? "walk" : model === "multimodal" ? "unknown" : "ride"
      const referenceId = `valhalla-route:${targetId}`
      const reference: Segment = {
        id: referenceId,
        kind: segmentKind,
        mode: segmentMode,
        fromPlaceId: fromPlace.id,
        toPlaceId: toPlace.id,
        departure: null,
        arrival: null,
        durationMinutes: result.durationMinutes,
        durationStatus: result.durationMinutes === null ? "unknown" : "estimate",
        distanceKm: result.distanceKm,
        geometry: result.geometry,
        geometryQuality: "reference",
        geometryDirection: "forward",
        geometrySourceUrl: result.endpointUrl,
        geometrySourceName: result.sourceName ?? "Valhalla route engine",
        geometrySourceModel: result.model,
        geometryDistanceKm: result.distanceKm,
        geometryDurationMinutes: result.durationMinutes,
        geometryEndpointSnapMeters: result.endpointSnapMeters,
        boardAt: null,
        exitAt: null,
        operatorPolicy: null,
        sourceUrl: result.endpointUrl,
        sourceName: result.sourceName ?? "Valhalla route engine",
        note: "Route shape and duration are estimates from the selected routing model. They do not confirm a schedule, transit service, fare, operator rule, or live condition.",
      }
      changeScenario((working) => {
        const day = working.days.find((item) => item.id === dayId)
        if (!day) return working
        if (target.kind === "segment") {
          const currentLeg = day.legs.find((item) => item.id === target.leg.id)
          const currentSegment = currentLeg?.segments.find((item) => item.id === target.segment.id)
          if (!currentLeg || !currentSegment) return working
          const geometryReference = attachValhallaGeometryReference(currentSegment, result, { fromPlaceId: fromPlace.id, toPlaceId: toPlace.id })
          currentLeg.segments = currentLeg.segments.map((item) => item.id === currentSegment.id ? geometryReference : item)
          if (currentLeg.segments.length === 1) {
            currentLeg.geometryQuality = "reference"
            currentLeg.reconnectRequired = false
          }
        } else if (target.kind === "activity-segment") {
          const activity = day.activities.find((item) => item.id === target.activity.id)
          const currentSegment = activity?.segments?.find((item) => item.id === target.segment.id)
          if (!activity || !currentSegment) return working
          const geometryReference = attachValhallaGeometryReference(currentSegment, result, { fromPlaceId: fromPlace.id, toPlaceId: toPlace.id })
          activity.segments = activity.segments?.map((item) => item.id === currentSegment.id ? geometryReference : item)
          if (activity.transport) activity.transport.geometryQuality = "reference"
        } else if (target.kind === "leg") {
          const leg = day.legs.find((item) => item.id === target.leg.id)
          if (!leg) return working
          leg.segments = [...leg.segments.filter((item) => item.id !== referenceId), reference]
          leg.geometryQuality = "reference"
          leg.reconnectRequired = false
          leg.mode = segmentMode
        } else {
          const activity = day.activities.find((item) => item.id === target.activity.id)
          if (!activity?.transport) return working
          activity.segments = [...(activity.segments ?? []).filter((item) => item.id !== referenceId), reference]
          activity.transport.geometryQuality = "reference"
        }
        working.edits.push({
          id: id(),
          action: "evidence",
          activityId: activityTarget?.id ?? (target.kind === "leg" || target.kind === "segment" ? target.leg.toActivityId : target.activity.id),
          before: target.kind === "segment" || target.kind === "activity-segment" ? { geometryQuality: target.segment.geometryQuality, geometryDirection: target.segment.geometryDirection ?? null, geometrySourceUrl: target.segment.geometrySourceUrl ?? null, geometrySourceModel: target.segment.geometrySourceModel ?? null, geometryEndpointSnapMeters: target.segment.geometryEndpointSnapMeters ?? null } : null,
          after: { provider: "Valhalla", geometryQuality: "reference", geometryDirection: "forward", geometrySourceUrl: result.endpointUrl, geometryModel: result.model, geometryEndpointSnapMeters: null, segmentId: target.kind === "segment" || target.kind === "activity-segment" ? target.segment.id : null },
          at: new Date().toISOString(),
          reason: "Added an explicitly requested route geometry reference.",
        })
        return working
      }, "Route geometry saved as a provider reference. Departure and operator details remain unconfirmed.")
      setRouteLookup(null)
    } catch (error) {
      const message = error instanceof DOMException && error.name === "AbortError"
        ? "The route request timed out. No route data was changed."
        : error instanceof Error ? error.message : "The route reference could not be loaded."
      setRouteLookup({ targetId, status: "error", message })
    } finally {
      window.clearTimeout(timeout)
    }
  }

  const saveGtfsRouteReference = (dayId: string, activityId: string, candidate: GtfsRouteCandidate, source: GtfsRouteSource) => {
    if (!store || !activeTrip) return false
    let feedUrl: URL
    let licenseUrl: URL
    try {
      feedUrl = new URL(source.sourceUrl)
      licenseUrl = new URL(source.licenseUrl)
    } catch { return false }
    const hasShape = Boolean(candidate.geometry && candidate.geometry.length > 1)
    if (feedUrl.protocol !== "https:" || licenseUrl.protocol !== "https:" || !source.licenseName.trim() || !source.attribution.trim() || !/^[a-f0-9]{64}$/.test(source.fileSha256) || (candidate.geometry !== null && !hasShape)) return false

    const next = cloneStore(store)
    const trip = next.trips.find((item) => item.id === activeTrip.id)
    if (!trip) return false
    let working = trip.scenarios.find((item) => item.id === trip.activeScenarioId)
    if (!working) return false
    if (working.immutable) {
      working = createScenario(trip, "Working plan")
      trip.scenarios.push(working)
      trip.activeScenarioId = working.id
    }
    const day = working.days.find((item) => item.id === dayId)
    const activity = day?.activities.find((item) => item.id === activityId)
    if (!activity?.transport) return false

    const checkedAt = new Date().toISOString()
    const coveredService = candidate.feedCoverage === "covered" && candidate.serviceState === "active"
    const fixedSchedule = coveredService && !candidate.frequencyBased && Boolean(candidate.departure && candidate.arrival)
    const transitStops = gtfsTransitStops(candidate, source)
    const schematicPath = hasShape ? null : gtfsSchematicStopPath(candidate.transitStops)
    const referenceGeometry = hasShape ? candidate.geometry : schematicPath
    const geometryQuality = hasShape ? "reference" : schematicPath ? "schematic" : "unknown"
    const sourceStatus: EvidenceStatus = coveredService ? "verified" : candidate.feedCoverage === "outside" ? "stale" : "unverified"
    const routeName = gtfsRouteDisplayName(candidate, activeTrip.locale)
    const originName = gtfsDisplayName(candidate.originName, candidate.originLocalName, candidate.originKoreanName, activeTrip.locale)
    const destinationName = gtfsDisplayName(candidate.destinationName, candidate.destinationLocalName, candidate.destinationKoreanName, activeTrip.locale)
    const headsign = gtfsDisplayName(candidate.headsign, candidate.headsignLocalName, candidate.headsignKoreanName, activeTrip.locale)
    const feedSourceName = `${routeName}${headsign ? ` · ${headsign}` : ""} · ${source.summary.publisherName}`.slice(0, 240)
    const pathEvidenceId = `gtfs-reference:${id()}`
    const licenseEvidenceId = `gtfs-license:${id()}`
    const validity = source.summary.endDate ? `${source.summary.endDate}T12:00:00.000Z` : null
    const pathEvidence: Evidence = {
      id: pathEvidenceId, field: hasShape ? "transport_geometry" : schematicPath ? "transit_stops" : "transport_schedule", sourceUrl: feedUrl.href, sourceName: feedSourceName,
      observedAt: checkedAt, validUntil: validity, status: sourceStatus,
      note: `${hasShape ? "GTFS static shape reference" : schematicPath ? "GTFS ordered stop coordinates; dotted map connector is schematic and is not the actual route path" : "GTFS ordered-stop schedule reference; the feed does not supply route geometry"} matched to ${originName} → ${destinationName}. Travel date: ${candidate.date}; feed service: ${candidate.serviceState}; feed coverage: ${candidate.feedCoverage}. This does not indicate live operation. SHA-256: ${source.fileSha256}. Attribution: ${source.attribution.trim()}. License: ${source.licenseName.trim()} (${licenseUrl.href}).`,
    }
    const licenseEvidence: Evidence = {
      id: licenseEvidenceId, field: "transport_geometry_license", sourceUrl: licenseUrl.href, sourceName: source.licenseName.trim().slice(0, 240),
      observedAt: checkedAt, validUntil: null, status: "unverified",
      note: `The person importing this local feed confirmed permission to retain and use it. Attribution: ${source.attribution.trim()}. Feed source: ${feedUrl.href}. SHA-256: ${source.fileSha256}.`,
    }
    const scheduleEvidence = fixedSchedule ? makeGtfsScheduleEvidence(candidate, feedUrl.href, feedSourceName, checkedAt, validity, sourceStatus, activeTrip.locale) : []
    const referenceId = `gtfs-route-reference:${activityId}`
    const previous = activity.segments?.find((item) => item.id === referenceId) ?? null
    if (referenceGeometry && geometryQuality !== "unknown") {
      const reference: Segment = {
        id: referenceId, kind: "ride", mode: activity.transport.mode,
        fromPlaceId: activity.transport.fromPlaceId, toPlaceId: activity.transport.toPlaceId,
        departure: fixedSchedule ? candidate.departure : null,
        arrival: fixedSchedule ? candidate.arrival : null,
        durationMinutes: fixedSchedule ? candidate.durationMinutes : null,
        durationStatus: fixedSchedule && candidate.durationMinutes !== null ? "verified" : "unknown",
        distanceKm: hasShape ? candidate.distanceKm : null, geometry: referenceGeometry, geometryQuality, geometryDirection: "forward", transitStops,
        boardAt: candidate.originPlatform ? `${originName} · ${candidate.originPlatform}` : originName,
        exitAt: candidate.destinationPlatform ? `${destinationName} · ${candidate.destinationPlatform}` : destinationName,
        operatorPolicy: null, sourceUrl: feedUrl.href, sourceName: feedSourceName,
        note: `${hasShape ? `Static GTFS route shape for ${candidate.date}; stop match confirmed locally.` : `The feed has no route shape. Its ordered stop points are joined with a dotted schematic connector; the actual ${candidate.routeMode ?? "transit"} path remains unknown.`} ${!coveredService ? "Schedule not applied because feed coverage or service calendar does not confirm this travel date." : candidate.frequencyBased ? "Frequency-based service applies to this date; fixed departure times were not inferred. This is not live." : "Published schedule for this date; not live."} Operator rules, family access, fares and real-time status remain unknown. ${source.licenseName.trim()} · ${source.attribution.trim()}.`,
      }
      activity.segments = [...(activity.segments ?? []).filter((item) => item.id !== referenceId && item.id !== `valhalla-route:${activityId}`), reference]
      activity.transport.geometryQuality = geometryQuality
    }
    activity.transport.sourceUrl = feedUrl.href
    activity.transport.sourceName = feedSourceName
    activity.transport.serviceStatus = sourceStatus
    activity.transport.boardAt = candidate.originPlatform ? `${originName} · ${candidate.originPlatform}` : originName
    activity.transport.exitAt = candidate.destinationPlatform ? `${destinationName} · ${candidate.destinationPlatform}` : destinationName
    if (fixedSchedule) activity.transport.operatorSchedule = {
      departure: candidate.departure, arrival: candidate.arrival, durationMinutes: candidate.durationMinutes,
      boardAt: activity.transport.boardAt, exitAt: activity.transport.exitAt,
      fareNote: activity.transport.operatorSchedule?.fareNote ?? null,
      operatorPolicy: activity.transport.operatorSchedule?.operatorPolicy ?? null,
    }
    activity.evidenceIds = [...new Set([...(activity.evidenceIds ?? []), pathEvidenceId, licenseEvidenceId, ...scheduleEvidence.map((item) => item.id)])]
    trip.evidence.push(pathEvidence, licenseEvidence, ...scheduleEvidence)
    working.edits.push({
      id: id(), action: "evidence", activityId,
      before: referenceGeometry ? previous ? { geometryQuality: previous.geometryQuality, sourceUrl: previous.sourceUrl } : null : null,
      after: { geometryQuality, geometrySupplied: hasShape, schematicStopsShown: Boolean(schematicPath), sourceUrl: feedUrl.href, serviceStatus: sourceStatus, feedHash: source.fileSha256 },
      at: checkedAt, reason: hasShape ? "Added a locally matched static GTFS route and schedule reference." : schematicPath ? "Added a locally matched GTFS stop sequence with a schematic connector; route path remains unknown." : "Added a locally matched GTFS schedule reference; route geometry remains unknown.",
    })
    commit(next)
    announce(hasShape
      ? coveredService ? "Transit shape and published schedule saved in this scenario. Live status is unknown." : "Transit shape saved as a reference. Schedule remains unknown for this date."
      : schematicPath ? fixedSchedule ? "Transit stops and a schematic connector saved. The actual route path is unknown; this schedule is static." : "Transit stops and a schematic connector saved. The actual route path and schedule remain unconfirmed."
      : fixedSchedule ? "Published schedule saved. This feed does not supply route geometry; live status is unknown." : "Transit schedule reference saved. Geometry and schedule for this date remain unknown.")
    return true
  }

  const saveGtfsLegRouteReference = (dayId: string, legId: string, segmentId: string, candidate: GtfsRouteCandidate, source: GtfsRouteSource) => {
    if (!store || !activeTrip) return false
    let feedUrl: URL
    let licenseUrl: URL
    try {
      feedUrl = new URL(source.sourceUrl)
      licenseUrl = new URL(source.licenseUrl)
    } catch { return false }
    const hasShape = Boolean(candidate.geometry && candidate.geometry.length > 1)
    if (feedUrl.protocol !== "https:" || licenseUrl.protocol !== "https:" || !source.licenseName.trim() || !source.attribution.trim() || !/^[a-f0-9]{64}$/.test(source.fileSha256) || (candidate.geometry !== null && !hasShape)) return false

    const next = cloneStore(store)
    const trip = next.trips.find((item) => item.id === activeTrip.id)
    if (!trip) return false
    let working = trip.scenarios.find((item) => item.id === trip.activeScenarioId)
    if (!working) return false
    if (working.immutable) {
      working = createScenario(trip, "Working plan")
      trip.scenarios.push(working)
      trip.activeScenarioId = working.id
    }
    const day = working.days.find((item) => item.id === dayId)
    const leg = day?.legs.find((item) => item.id === legId)
    const segment = leg?.segments.find((item) => item.id === segmentId)
    const gtfsTransitModes: TransportMode[] = ["rail", "metro", "bus", "shuttle", "ropeway", "ferry"]
    if (!day || !leg || !segment || segment.kind !== "ride" || !gtfsTransitModes.includes(segment.mode) || candidate.routeMode !== segment.mode) return false

    const checkedAt = new Date().toISOString()
    const coveredService = candidate.feedCoverage === "covered" && candidate.serviceState === "active"
    const fixedSchedule = coveredService && !candidate.frequencyBased && Boolean(candidate.departure && candidate.arrival)
    const sourceStatus: EvidenceStatus = fixedSchedule ? "verified" : candidate.feedCoverage === "outside" ? "stale" : "unverified"
    const transitStops = gtfsTransitStops(candidate, source)
    const schematicPath = hasShape ? null : gtfsSchematicStopPath(candidate.transitStops)
    const existingTrace = Boolean(segment.geometry && segment.geometry.length > 1 && (segment.geometryQuality === "verified" || segment.geometryQuality === "reference"))
    const drawSchematic = Boolean(schematicPath && !existingTrace)
    const routeName = gtfsRouteDisplayName(candidate, activeTrip.locale)
    const originName = gtfsDisplayName(candidate.originName, candidate.originLocalName, candidate.originKoreanName, activeTrip.locale)
    const destinationName = gtfsDisplayName(candidate.destinationName, candidate.destinationLocalName, candidate.destinationKoreanName, activeTrip.locale)
    const headsign = gtfsDisplayName(candidate.headsign, candidate.headsignLocalName, candidate.headsignKoreanName, activeTrip.locale)
    const feedSourceName = `${routeName}${headsign ? ` · ${headsign}` : ""} · ${source.summary.publisherName}`.slice(0, 240)
    const pathEvidenceId = `gtfs-reference:${id()}`
    const licenseEvidenceId = `gtfs-license:${id()}`
    const validity = source.summary.endDate ? `${source.summary.endDate}T12:00:00.000Z` : null
    const scheduleEvidence = fixedSchedule ? makeGtfsScheduleEvidence(candidate, feedUrl.href, feedSourceName, checkedAt, validity, sourceStatus, activeTrip.locale) : []
    trip.evidence.push({
      id: pathEvidenceId, field: hasShape ? "transport_geometry" : transitStops.length > 1 ? "transit_stops" : "transport_schedule", sourceUrl: feedUrl.href, sourceName: feedSourceName,
      observedAt: checkedAt, validUntil: validity, status: sourceStatus,
      note: `${hasShape ? "GTFS static shape reference" : transitStops.length > 1 ? "GTFS ordered stop coordinates; dotted map connector is schematic and is not the actual route path" : "GTFS ordered-stop schedule reference; the feed does not supply route geometry"} matched to ${originName} → ${destinationName}. Travel date: ${candidate.date}; feed service: ${candidate.serviceState}; feed coverage: ${candidate.feedCoverage}. This does not indicate live operation. SHA-256: ${source.fileSha256}. Attribution: ${source.attribution.trim()}. License: ${source.licenseName.trim()} (${licenseUrl.href}).`,
    }, {
      id: licenseEvidenceId, field: "transport_geometry_license", sourceUrl: licenseUrl.href, sourceName: source.licenseName.trim().slice(0, 240),
      observedAt: checkedAt, validUntil: null, status: "unverified",
      note: `The person importing this local feed confirmed permission to retain and use it. Attribution: ${source.attribution.trim()}. Feed source: ${feedUrl.href}. SHA-256: ${source.fileSha256}.`,
    })
    trip.evidence.push(...scheduleEvidence)
    const previous = { geometryQuality: segment.geometryQuality, geometryDirection: segment.geometryDirection ?? null, geometry: segment.geometry, transitStops: segment.transitStops ?? null, departure: segment.departure, arrival: segment.arrival, durationMinutes: segment.durationMinutes, durationStatus: segment.durationStatus, boardAt: segment.boardAt, exitAt: segment.exitAt, sourceUrl: segment.sourceUrl }
    if (hasShape && candidate.geometry) {
      segment.geometry = candidate.geometry
      segment.geometryQuality = "reference"
      segment.geometryDirection = "forward"
      segment.distanceKm = candidate.distanceKm
      leg.geometryQuality = "reference"
      segment.geometrySourceUrl = feedUrl.href
      segment.geometrySourceName = feedSourceName
    } else if (drawSchematic && schematicPath) {
      segment.geometry = schematicPath
      segment.geometryQuality = "schematic"
      segment.geometryDirection = "forward"
      segment.distanceKm = null
      segment.geometryDistanceKm = null
      segment.geometryDurationMinutes = null
      segment.geometryEndpointSnapMeters = null
      segment.geometrySourceUrl = null
      segment.geometrySourceName = null
    }
    if (transitStops.length > 1) segment.transitStops = transitStops
    if (fixedSchedule) {
      segment.departure = candidate.departure
      segment.arrival = candidate.arrival
      segment.durationMinutes = candidate.durationMinutes
      segment.durationStatus = candidate.durationMinutes === null ? "unknown" : "verified"
    }
    segment.boardAt = candidate.originPlatform ? `${originName} · ${candidate.originPlatform}` : originName
    segment.exitAt = candidate.destinationPlatform ? `${destinationName} · ${candidate.destinationPlatform}` : destinationName
    segment.sourceUrl = feedUrl.href
    segment.sourceName = feedSourceName
    segment.note = hasShape
      ? `Static GTFS route shape for ${candidate.date}; stop match confirmed locally. ${fixedSchedule ? "Published static schedule saved; not live." : "Schedule is unconfirmed for this date."} Operator rules, family access, fares and live status remain unknown. ${source.licenseName.trim()} · ${source.attribution.trim()}.`
      : transitStops.length > 1
        ? `${existingTrace && !hasShape ? "Existing route geometry is preserved." : "The feed has no route shape. Its ordered stop points are joined with a dotted schematic connector; the actual route path remains unknown."} ${fixedSchedule ? "Published static schedule saved; not live." : "Schedule is unconfirmed for this date."} Operator rules, family access, fares and live status remain unknown. ${source.licenseName.trim()} · ${source.attribution.trim()}.`
        : `GTFS ordered-stop timetable reference for ${candidate.date}; this feed does not supply route geometry, which remains ${segment.geometryQuality}. ${fixedSchedule ? "Published static schedule saved; not live." : "Schedule is unconfirmed for this date."} Operator rules, family access, fares and live status remain unknown. ${source.licenseName.trim()} · ${source.attribution.trim()}.`
    const linkedActivities = [leg.fromActivityId, leg.toActivityId].map((activityId) => day.activities.find((item) => item.id === activityId)).filter((activity): activity is Activity => Boolean(activity))
    for (const activity of linkedActivities) activity.evidenceIds = [...new Set([...(activity.evidenceIds ?? []), pathEvidenceId, licenseEvidenceId, ...scheduleEvidence.map((item) => item.id)])]
    working.edits.push({
      id: id(), action: "evidence", activityId: leg.fromActivityId,
      before: previous,
      after: { geometryQuality: segment.geometryQuality, geometryDirection: segment.geometryDirection ?? null, geometrySupplied: hasShape, schematicStopsShown: transitStops.length > 1, departure: segment.departure, arrival: segment.arrival, sourceUrl: feedUrl.href, serviceStatus: sourceStatus, feedHash: source.fileSha256 },
      at: checkedAt, reason: hasShape ? "Added a locally matched GTFS route and schedule reference to this connection." : transitStops.length > 1 ? "Added a locally matched GTFS stop sequence with a schematic connector; route path remains unknown." : "Added a locally matched GTFS schedule reference; route geometry remains unknown.",
    })
    commit(next)
    announce(hasShape
      ? fixedSchedule ? "Transit shape and published schedule saved in this scenario. Live status is unknown." : "Transit shape saved as a reference. Schedule remains unknown for this date."
      : transitStops.length > 1 ? fixedSchedule ? "Transit stops and a schematic connector saved. The actual route path is unknown; this schedule is static." : "Transit stops and a schematic connector saved. The actual route path and schedule remain unconfirmed."
      : fixedSchedule ? "Published schedule saved. This feed does not supply route geometry; live status is unknown." : "Transit schedule reference saved. Geometry and schedule for this date remain unknown.")
    return true
  }

  const saveMlitRailReferencesBatch = (requests: { dayId: string; target: RouteReferenceTarget; candidate: MlitRailRouteCandidate }[]) => {
    const currentStore = storeRef.current ?? store
    if (!currentStore || !activeTrip || requests.length === 0) return { appliedKeys: [], failed: requests.length }
    const next = cloneStore(currentStore)
    const trip = next.trips.find((item) => item.id === activeTrip.id)
    if (!trip) return { appliedKeys: [], failed: requests.length }
    let working = trip.scenarios.find((item) => item.id === trip.activeScenarioId)
    if (!working) return { appliedKeys: [], failed: requests.length }
    if (working.immutable) {
      working = createScenario(trip, "Working plan")
      trip.scenarios.push(working)
      trip.activeScenarioId = working.id
    }
    const checkedAt = new Date().toISOString()
    const appliedKeys: string[] = []
    for (const { dayId, target, candidate } of requests) {
      if (candidate.sourceUrl !== MLIT_RAIL_SOURCE_URL || candidate.licenseUrl !== MLIT_RAIL_LICENSE_URL || candidate.attribution !== MLIT_RAIL_ATTRIBUTION || candidate.archiveSha256 !== "aaf76af133b2e771e538fabc4646d2e443dc1d5a67b221382a28d744e706cc9f" || candidate.geometry.length < 2 || !Number.isFinite(candidate.distanceKm) || candidate.distanceKm <= 0) continue
      if (candidate.geometry.some(([longitude, latitude]) => !Number.isFinite(longitude) || !Number.isFinite(latitude) || longitude < 139 || longitude > 143 || latitude < 41 || latitude > 45)) continue
      const day = working.days.find((item) => item.id === dayId)
      if (!day) continue

      let mode: TransportMode
      let targetId: string
      let originPlaceId: string | null
      let destinationPlaceId: string | null
      let activity: Activity | undefined
      let activitySegment: Segment | undefined
      let legSegment: Segment | undefined
      let routeLeg: RouteLeg | undefined
      if (target.kind === "activity") {
        targetId = target.activity.id
        activity = day.activities.find((item) => item.id === targetId)
        if (!activity?.transport) continue
        mode = activity.transport.mode
        originPlaceId = activity.transport.fromPlaceId
        destinationPlaceId = activity.transport.toPlaceId
      } else if (target.kind === "activity-segment") {
        targetId = `activity-segment:${target.activity.id}:${target.segment.id}`
        activity = day.activities.find((item) => item.id === target.activity.id)
        activitySegment = activity?.segments?.find((item) => item.id === target.segment.id)
        if (!activity || !activitySegment) continue
        mode = activitySegment.mode
        originPlaceId = activitySegment.fromPlaceId ?? (activity.segments?.length === 1 ? activity.transport?.fromPlaceId : null) ?? ""
        destinationPlaceId = activitySegment.toPlaceId ?? (activity.segments?.length === 1 ? activity.transport?.toPlaceId : null) ?? ""
      } else if (target.kind === "segment") {
        targetId = `leg-segment:${target.leg.id}:${target.segment.id}`
        routeLeg = day.legs.find((item) => item.id === target.leg.id)
        legSegment = routeLeg?.segments.find((item) => item.id === target.segment.id)
        if (!routeLeg || !legSegment) continue
        mode = legSegment.mode === "unknown" ? routeLeg.mode : legSegment.mode
        originPlaceId = legSegment.fromPlaceId ?? null
        destinationPlaceId = legSegment.toPlaceId ?? null
      } else {
        targetId = target.leg.id
        routeLeg = day.legs.find((item) => item.id === targetId)
        if (!routeLeg || routeLeg.segments.length !== 1) continue
        mode = routeLeg.mode
        if (routeLeg.segments[0].mode !== "unknown" && routeLeg.segments[0].mode !== mode) continue
        legSegment = routeLeg.segments[0]
        const endpoints = resolveMlitRailRouteEndpointPlaces(day, routeLeg, trip.places)
        originPlaceId = legSegment.fromPlaceId ?? endpoints?.origin.id ?? null
        destinationPlaceId = legSegment.toPlaceId ?? endpoints?.destination.id ?? null
      }
      if (mode !== "rail" && mode !== "metro") continue
      const originPlace = trip.places.find((item) => item.id === originPlaceId)
      const destinationPlace = trip.places.find((item) => item.id === destinationPlaceId)
      const currentSegment = activitySegment ?? legSegment
      const originName = mlitStationEndpointName(currentSegment?.boardAt) ?? originPlace?.localName ?? originPlace?.name ?? null
      const destinationName = mlitStationEndpointName(currentSegment?.exitAt) ?? destinationPlace?.localName ?? destinationPlace?.name ?? null
      const fallbackEndpoints = activitySegment
        ? { origin: trip.places.find((item) => item.id === activity?.transport?.fromPlaceId), destination: trip.places.find((item) => item.id === activity?.transport?.toPlaceId) }
        : routeLeg?.segments.length === 1
          ? resolveMlitRailRouteEndpointPlaces(day, routeLeg, trip.places) ?? undefined
          : undefined
      const candidateMatchesEndpoints = currentSegment
        ? mlitRailCandidateMatchesSegmentEndpoints(candidate, currentSegment, trip.places, fallbackEndpoints)
        : Boolean(originName && destinationName && normalizeMlitStationName(originName) === normalizeMlitStationName(candidate.originName) && normalizeMlitStationName(destinationName) === normalizeMlitStationName(candidate.destinationName))
      if (!candidateMatchesEndpoints) continue
      if ((mode === "rail" && !["11", "12"].includes(candidate.category)) || (mode === "metro" && candidate.category !== "16")) continue

      const referenceId = `mlit-rail-reference:${targetId}`
      const pathEvidenceId = `mlit-rail-path:${id()}`
      const licenseEvidenceId = `mlit-rail-license:${id()}`
      const railSourceName = `${candidate.routeName} · ${candidate.operatorName} · MLIT N02-25`.slice(0, 240)
      const evidenceNote = `${candidate.note} Source archive SHA-256: ${candidate.archiveSha256}. ${candidate.attribution} CC BY 4.0 (${candidate.licenseUrl}).`
      const pathEvidence: Evidence = {
        id: pathEvidenceId, field: "transport_geometry", sourceUrl: candidate.sourceUrl, sourceName: railSourceName,
        observedAt: checkedAt, validUntil: null, status: "unverified", note: evidenceNote,
      }
      const licenseEvidence: Evidence = {
        id: licenseEvidenceId, field: "transport_geometry_license", sourceUrl: candidate.licenseUrl, sourceName: "CC BY 4.0 · National Land Numerical Information",
        observedAt: checkedAt, validUntil: null, status: "unverified",
        note: `Public railway infrastructure geometry filtered to the selected region and matched locally by exact station name, line and operator. ${candidate.attribution} Source archive SHA-256: ${candidate.archiveSha256}.`,
      }
      const previousGeometryQuality = activitySegment?.geometryQuality ?? legSegment?.geometryQuality ?? routeLeg?.geometryQuality ?? activity?.transport?.geometryQuality ?? "unknown"
      const existing = activitySegment ?? legSegment ?? activity?.segments?.find((item) => [referenceId, `valhalla-route:${targetId}`, `gtfs-route-reference:${targetId}`].includes(item.id)) ?? routeLeg?.segments[0]
      const reference: Segment = attachMlitRailCorridorReference(existing, {
        id: referenceId,
        fromPlaceId: mlitStationPlaceId(originPlaceId, mlitStationEndpointName(currentSegment?.boardAt), trip.places),
        toPlaceId: mlitStationPlaceId(destinationPlaceId, mlitStationEndpointName(currentSegment?.exitAt), trip.places),
        mode,
      }, candidate)
      reference.note = `${reference.note} ${candidate.attribution} CC BY 4.0 (${candidate.licenseUrl}).`.slice(0, 2400)

      if (target.kind === "activity-segment" && activity && activitySegment) {
        activity.segments = activity.segments?.map((item) => item.id === activitySegment.id ? reference : item)
        if (activity.transport) activity.transport.geometryQuality = "reference"
        activity.evidenceIds = [...new Set([...(activity.evidenceIds ?? []), pathEvidenceId, licenseEvidenceId])]
      } else if (target.kind === "segment" && routeLeg && legSegment) {
        routeLeg.segments = routeLeg.segments.map((item) => item.id === legSegment!.id ? reference : item)
        if (routeLeg.segments.length === 1) routeLeg.geometryQuality = "reference"
      } else if (activity?.transport) {
        activity.segments = [...(activity.segments ?? []).filter((item) => ![referenceId, `valhalla-route:${targetId}`, `gtfs-route-reference:${targetId}`].includes(item.id)), reference]
        activity.transport.geometryQuality = "reference"
        activity.transport.sourceUrl = activity.transport.sourceUrl ?? candidate.sourceUrl
        activity.transport.sourceName = activity.transport.sourceName ?? railSourceName
        activity.transport.boardAt = activity.transport.boardAt ?? candidate.originName
        activity.transport.exitAt = activity.transport.exitAt ?? candidate.destinationName
        activity.evidenceIds = [...new Set([...(activity.evidenceIds ?? []), pathEvidenceId, licenseEvidenceId])]
      } else if (routeLeg) {
        routeLeg.segments = [reference]
        routeLeg.geometryQuality = "reference"
        routeLeg.reconnectRequired = false
      } else continue

      trip.evidence.push(pathEvidence, licenseEvidence)
      working.edits.push({
        id: id(), action: "evidence", activityId: activity?.id ?? routeLeg?.toActivityId ?? "unknown-activity",
        before: { geometryQuality: previousGeometryQuality, geometryDirection: existing?.geometryDirection ?? null, sourceUrl: existing?.sourceUrl ?? null },
        after: { geometryQuality: "reference", geometryDirection: "forward", sourceUrl: candidate.sourceUrl, routeName: candidate.routeName, distanceKm: candidate.distanceKm, releaseThrough: candidate.releaseThrough, duration: "unknown", liveStatus: "unknown" },
        at: checkedAt, reason: "Added a locally matched official rail infrastructure corridor reference.",
      })
      appliedKeys.push(`${dayId}:${targetId}`)
    }
    if (!appliedKeys.length) return { appliedKeys, failed: requests.length }
    commit(next)
    announce(activeTrip.locale === "ko" ? `${appliedKeys.length}개 공식 선로 참조를 시나리오에 저장했습니다. 소요 시간과 실시간 운행은 미확인입니다.` : `${appliedKeys.length} official corridor references saved to this scenario. Duration and live service remain unknown.`)
    return { appliedKeys, failed: requests.length - appliedKeys.length }
  }

  const saveMlitRailReference = (dayId: string, target: RouteReferenceTarget, candidate: MlitRailRouteCandidate) => {
    return saveMlitRailReferencesBatch([{ dayId, target, candidate }]).appliedKeys.length === 1
  }

  const saveMlitRailTripBatch = (references: { dayId: string; legId: string; target: MlitRailDayRouteCandidate["target"]; candidate: MlitRailRouteCandidate }[]) => {
    const currentStore = storeRef.current ?? store
    const trip = currentStore?.trips.find((item) => item.id === activeTrip?.id)
    const scenario = trip?.scenarios.find((item) => item.id === trip.activeScenarioId)
    const requests: { dayId: string; target: RouteReferenceTarget; candidate: MlitRailRouteCandidate }[] = []
    for (const { dayId, target, candidate } of references) {
      const day = scenario?.days.find((item) => item.id === dayId)
      if (target.kind === "leg") {
        const leg = day?.legs.find((item) => item.id === target.legId)
        if (leg) requests.push({ dayId, target: { kind: "leg", leg }, candidate })
        continue
      }
      if (target.kind === "leg-segment") {
        const leg = day?.legs.find((item) => item.id === target.legId)
        const segment = leg?.segments.find((item) => item.id === target.segmentId)
        if (leg && segment) requests.push({ dayId, target: { kind: "segment", leg, segment }, candidate })
        continue
      }
      const activity = day?.activities.find((item) => item.id === target.activityId)
      const segment = activity?.segments?.find((item) => item.id === target.segmentId)
      if (activity && segment) requests.push({ dayId, target: { kind: "activity-segment", activity, segment }, candidate })
    }
    const result = saveMlitRailReferencesBatch(requests)
    return { ...result, failed: result.failed + references.length - requests.length }
  }

  const undo = async () => {
    const snapshot = undoStack.current.pop() ?? await loadLatestUndoSnapshot().catch(() => null)
    if (!snapshot) { announce("No change to undo."); return }
    const previous = preserveCurrentPrivatePhotos(snapshot, storeRef.current ?? store ?? snapshot)
    storeRef.current = previous
    setStore(previous)
    const revision = ++latestSaveRevision.current
    setIsSaving(true)
    try {
      await queueUndoPersistence(async () => {
        await removeLatestUndoSnapshot()
      })
      await queueStorePersistence(previous)
      announce("Last change undone.")
    } catch {
      undoStack.current.push(previous)
      announce("Undo could not be saved. Export your trip before continuing.")
    } finally {
      if (revision === latestSaveRevision.current) setIsSaving(false)
    }
  }

  const selectTrip = (tripId: string) => {
    if (!store) return
    const next = cloneStore(store)
    next.activeTripId = tripId
    commit(next)
    const trip = next.trips.find((item) => item.id === tripId)
    const active = trip?.scenarios.find((item) => item.id === trip?.activeScenarioId)
    setSelectedDayId(active?.days[0]?.id ?? null)
    setSelectedActivityId(null)
    navigateToSection("plan")
    setMapAllDates(false)
  }

  const startScenario = (name = "What if…") => {
    updateTrip((trip) => {
      const next = createScenario(trip, name)
      trip.scenarios.push(next)
      trip.activeScenarioId = next.id
    })
    setModal(null)
    setDiffOpen(true)
    announce("Scenario created from the current plan.")
  }

  const startAlternativeScenario = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const alternative = activeTrip?.conditionalPlans?.find((item) => item.id === pendingAlternative)
    if (!activeTrip || !alternative) return
    const previousScenario = activeTrip.scenarios.find((item) => item.id === activeTrip.activeScenarioId) ?? null
    const form = new FormData(event.currentTarget)
    const skippedIds = form.getAll("skipActivity").map(String)
    try {
      const branch = createConditionalScenario(activeTrip, alternative, skippedIds)
      updateTrip((trip) => {
        trip.scenarios.push(branch)
        trip.activeScenarioId = branch.id
      })
      if (previousScenario) scheduleAffectedWalkRoutes(previousScenario, branch, activeTrip.places, activeTrip.places, activeTrip.id)
      setModal(null)
      setPendingAlternative(null)
      setModalError("")
      setDiffOpen(true)
      navigateToSection("plan")
      setSheet("expanded")
      announce("A separate alternative branch is ready. Unselected stops and the maximum plan remain intact.")
    } catch (error) {
      setModalError(error instanceof Error ? error.message : "This alternative could not be applied.")
    }
  }

  const applyActivityStatus = (activity: Activity, status: Activity["status"], allowProtectedSkip = false) => {
    changeScenario((working) => setActivityStatus(working, activity.id, status, status === "skipped" ? "Skipped from the itinerary." : status === "done" ? "Marked complete in Today mode." : "Restored to the plan.", { allowProtectedSkip }), status === "done" ? "Progress saved on this device." : "Plan updated. Reconnected route stays unknown.")
    setPendingSkip(null)
    setModal(null)
  }

  const handleActivityStatus = (activity: Activity, status: Activity["status"]) => {
    if (status === "skipped" && (activity.fixed || activity.priority === "core" || activity.priorityEvidenceStatus === "unknown")) {
      setPendingSkip(activity.id)
      setModal("skip")
      return
    }
    applyActivityStatus(activity, status)
  }

  const handleActivityFixed = (activityId: string, fixed: boolean, reason: string) => {
    if (fixed && !reason.trim()) return false
    changeScenario((working) => setActivityFixed(working, activityId, fixed, reason), fixed ? "Fixed event saved in this plan." : "Fixed status removed from this plan.")
    return true
  }

  const confirmProtectedSkip = () => {
    const activity = selectedDay?.activities.find((item) => item.id === pendingSkip) ?? days.flatMap((day) => day.activities).find((item) => item.id === pendingSkip)
    if (activity) applyActivityStatus(activity, "skipped", true)
  }

  const handleMove = (activity: Activity, direction: -1 | 1) => {
    changeScenario((working) => moveActivity(working, activity.id, direction), "Plan reordered. New travel connections without matching evidence are left unknown.")
  }

  const handleDelay = (activity: Activity) => {
    changeScenario((working) => {
      const next = structuredClone(working)
      const target = next.days.flatMap((day) => day.activities).find((item) => item.id === activity.id)
      if (target) {
        const before = target.delayMinutes
        target.delayMinutes += 15
        next.edits.push({ id: id(), action: "delay", activityId: activity.id, before, after: target.delayMinutes, at: new Date().toISOString(), reason: "User reported a 15 minute delay." })
      }
      return next
    }, "Delay added. Fixed events and unknown routes remain visible as conflicts.")
  }

  const handleAddActivity = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!selectedDay || !activeTrip) return
    const form = new FormData(event.currentTarget)
    const activity = newActivity()
    activity.title = String(form.get("title") || "New activity").trim()
    const address = String(form.get("placeAddress") || "").trim()
    const longitudeText = String(form.get("longitude") || "").trim()
    const latitudeText = String(form.get("latitude") || "").trim()
    const sourceText = String(form.get("coordinateSource") || "").trim()
    const coordinateKindValue = String(form.get("coordinateKind") || "")
    const coordinateKind = ["venue_entrance", "representative_point", "facility_proxy"].includes(coordinateKindValue) ? coordinateKindValue as PlaceCoordinateKind : null
    const hasCoordinates = Boolean(longitudeText || latitudeText)
    let sourceUrl: string | null = null
    if (sourceText) {
      try {
        const parsedSource = new URL(sourceText)
        if (parsedSource.protocol !== "https:" || parsedSource.username || parsedSource.password) throw new Error("invalid source")
        sourceUrl = parsedSource.href
      } catch {
        setModalError(activeTrip.locale === "ko" ? "위치 출처는 자격 정보가 없는 HTTPS 링크를 입력하세요." : "Use an HTTPS source link without embedded credentials.")
        return
      }
    }
    if (hasCoordinates && (!longitudeText || !latitudeText)) {
      setModalError(activeTrip.locale === "ko" ? "경도와 위도를 모두 입력하세요." : "Enter both longitude and latitude.")
      return
    }
    if (sourceUrl && !address && !hasCoordinates) {
      setModalError(activeTrip.locale === "ko" ? "출처 링크를 쓰려면 주소 메모나 좌표를 함께 입력하세요." : "Add an address note or coordinates with the source link.")
      return
    }
    let coordinate: [number, number] | null = null
    if (hasCoordinates) {
      const longitude = Number(longitudeText)
      const latitude = Number(latitudeText)
      if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180 || !Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
        setModalError(activeTrip.locale === "ko" ? "경도는 −180~180, 위도는 −90~90 사이여야 합니다." : "Longitude must be −180 to 180 and latitude −90 to 90.")
        return
      }
      if (!sourceUrl) {
        setModalError(activeTrip.locale === "ko" ? "지도 위치에는 출처 HTTPS 링크가 필요합니다." : "Add an HTTPS source link before placing a coordinate on the map.")
        return
      }
      if (!coordinateKind) {
        setModalError(activeTrip.locale === "ko" ? "지도 점의 유형을 선택하세요." : "Choose what kind of map point this is.")
        return
      }
      coordinate = [longitude, latitude]
    }
    const hasPlaceDetails = Boolean(address || coordinate || sourceUrl)
    const place: Place | null = hasPlaceDetails ? {
      id: id(), name: activity.title, localName: null, coordinate, coordinateKind: coordinate ? coordinateKind : null, address: address || null, sourceUrl,
      evidence: [{ id: id(), field: coordinate ? "coordinate" : "address", sourceUrl, sourceName: sourceUrl ? "User supplied source" : null, observedAt: new Date().toISOString(), validUntil: null, status: sourceUrl ? "unverified" : "unknown", note: coordinate ? "Coordinates entered with a source link; not independently verified." : "Location details entered by the user; not independently verified." }],
      familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null }, photoIds: [],
    } : null
    if (place) activity.placeId = place.id
    activity.kind = String(form.get("kind") || "place") as ActivityKind
    activity.priority = String(form.get("priority") || "optional") as Activity["priority"]
    activity.priorityEvidenceStatus = "planned"
    activity.targetStart = String(form.get("targetStart") || "") || null
    activity.targetEnd = String(form.get("targetEnd") || "") || null
    activity.targetTimeText = activity.targetStart && activity.targetEnd ? `${activity.targetStart}–${activity.targetEnd}` : null
    activity.durationMinutes = form.get("duration") ? Number(form.get("duration")) : null
    activity.timeStatus = activity.targetTimeText ? "planned" : "unknown"
    activity.fixed = form.get("fixed") === "on"
    activity.fixedReason = activity.fixed ? "User marked fixed." : null
    activity.reason = String(form.get("reason") || "")
    changeScenario((working) => {
      const next = structuredClone(working)
      const day = next.days.find((item) => item.id === selectedDay.id)
      if (day) {
        const previous = [...day.activities].reverse().find((item) => item.status !== "skipped")
        day.activities.push(activity)
        if (previous) day.legs.push({
          id: `reconnect:${previous.id}:${activity.id}`, fromActivityId: previous.id, toActivityId: activity.id, mode: "unknown", label: `${previous.title} → ${activity.title}`,
          segments: [{ id: `unknown:${previous.id}:${activity.id}`, kind: "transfer", mode: "unknown", departure: null, arrival: null, durationMinutes: null, durationStatus: "unknown", distanceKm: null, geometry: null, geometryQuality: "unknown", boardAt: null, exitAt: null, operatorPolicy: null, sourceUrl: null, sourceName: null, note: "No route evidence has been supplied." }],
          geometryQuality: "unknown", branchKind: "main", continuityGroup: null, reconnectRequired: true,
        })
      }
      return next
    }, place?.coordinate
      ? "Activity added with a user-supplied coordinate. Verify its location and route before relying on it."
      : place
        ? "Activity and location note added. Map position and route remain unknown."
        : "Activity added. Its route and place remain unknown until you add evidence.",
    place ? (trip) => { trip.places.push(place) } : undefined)
    setSelectedActivityId(activity.id)
    setInspectorOpen(true)
    setModalError("")
    setModal(null)
  }

  const handleReplaceActivity = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!selectedDay || !pendingReplace) return
    const form = new FormData(event.currentTarget)
    const titleInput = String(form.get("title") || "").trim()
    const placeIdInput = String(form.get("placeId") || "")
    const replacementPlace = placeIdInput ? activeTrip?.places.find((place) => place.id === placeIdInput) : undefined
    if (placeIdInput && !replacementPlace) {
      setModalError("That saved place is no longer available. Choose another candidate or clear the place selection.")
      return
    }
    const title = titleInput || replacementPlace?.name || ""
    const reason = String(form.get("reason") || "")
    changeScenario((working) => {
      const next = structuredClone(working)
      const day = next.days.find((item) => item.id === selectedDay.id)
      const index = day?.activities.findIndex((activity) => activity.id === pendingReplace) ?? -1
      if (!day || index < 0) return next
      const replaced = day.activities[index]
      const before = { title: replaced.title, placeId: replaced.placeId }
      replaced.title = title
      replaced.localTitle = replacementPlace?.localName ?? null
      replaced.placeId = replacementPlace?.id ?? null
      replaced.reason = reason
      replaced.notes = replacementPlace
        ? "Replacement uses the selected saved place and its existing coordinate evidence. New route, timing and operating facts remain unknown."
        : "Replacement location and route evidence are unknown."
      replaced.kind = String(form.get("kind") || "place") as ActivityKind
      replaced.status = "planned"
      replaced.durationMinutes = null
      replaced.targetStart = null
      replaced.targetEnd = null
      replaced.targetTimeText = null
      replaced.timeStatus = "unknown"
      replaced.segments = []
      delete replaced.transport
      const previous = [...day.activities.slice(0, index)].reverse().find((activity) => activity.status !== "skipped")
      const following = day.activities.slice(index + 1).find((activity) => activity.status !== "skipped")
      day.legs = day.legs.filter((leg) => leg.fromActivityId !== pendingReplace && leg.toActivityId !== pendingReplace)
      for (const [from, to] of [[previous, replaced], [replaced, following]] as const) {
        if (!from || !to) continue
        day.legs.push({
          id: `reconnect:${from.id}:${to.id}`, fromActivityId: from.id, toActivityId: to.id, mode: "unknown", label: `${from.title} → ${to.title}`,
          segments: [{ id: `unknown:${from.id}:${to.id}`, kind: "transfer", mode: "unknown", departure: null, arrival: null, durationMinutes: null, durationStatus: "unknown", distanceKm: null, geometry: null, geometryQuality: "unknown", boardAt: null, exitAt: null, operatorPolicy: null, sourceUrl: null, sourceName: null, note: "Replacement route needs new evidence." }],
          geometryQuality: "unknown", branchKind: "main", continuityGroup: null, reconnectRequired: true,
        })
      }
      next.edits.push({ id: id(), action: "replace", activityId: pendingReplace, before, after: { title, placeId: replacementPlace?.id ?? null }, at: new Date().toISOString(), reason: "Replaced an optional experience." })
      return next
    }, replacementPlace
      ? "Activity replaced with the selected saved place. Its map point keeps its existing evidence status; adjoining routes and schedule are unknown until sourced."
      : "Activity replaced. Its location, schedule and new route are unknown until sourced.")
    setSelectedActivityId(pendingReplace)
    setInspectorOpen(true)
    setPendingReplace(null)
    setModal(null)
  }

  const handleAddCost = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!activeTrip) return
    const form = new FormData(event.currentTarget)
    const amount = String(form.get("amount") || "").trim()
    const line: CostLine = {
      id: id(), label: String(form.get("title") || "Trip cost").trim(), amountMinor: amount ? majorToMinor(Number(amount), String(form.get("currency") || "USD").toUpperCase()) : null,
      currency: String(form.get("currency") || "USD").toUpperCase(), quantity: Number(form.get("quantity") || 1),
      category: String(form.get("category") || "other") as CostLine["category"], status: String(form.get("status") || "planned") as CostLine["status"],
      sourceUrl: null, note: String(form.get("note") || ""),
    }
    updateTrip((trip) => { trip.costs.push(line) })
    setModal(null)
  }

  const handleAddBooking = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!activeTrip) return
    const form = new FormData(event.currentTarget)
    updateTrip((trip) => {
      trip.bookings.push({
        id: id(), title: String(form.get("title") || "Booking").trim(), kind: String(form.get("kind") || "other") as Trip["bookings"][number]["kind"],
        status: String(form.get("status") || "planned") as Trip["bookings"][number]["status"], startsAt: null, endsAt: null,
        provider: String(form.get("provider") || "") || null, confirmationCode: String(form.get("code") || "") || null,
        privateNotes: String(form.get("note") || ""), costLineId: null,
      })
    })
    setModal(null)
  }

  const handleNewTrip = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!store) return
    const form = new FormData(event.currentTarget)
    const name = String(form.get("name") || "").trim()
    const date = String(form.get("date") || "")
    const timezone = String(form.get("timezone") || "UTC")
    try { new Intl.DateTimeFormat("en", { timeZone: timezone }).format() }
    catch { setModalError("Enter a valid IANA time zone, such as Asia/Tokyo."); return }
    if (!name || !/^\d{4}-\d{2}-\d{2}$/.test(date)) { setModalError("Trip name and start date are required."); return }
    const created = newTrip(name, date, timezone)
    try {
      const currentStore = storeRef.current ?? store
      if (!currentStore) throw new Error("The local trip library is still loading.")
      const next = { ...currentStore, activeTripId: created.id, trips: [...currentStore.trips, created] }
      pushUndoState(currentStore)
      storeRef.current = next
      setStore(next)
      const revision = ++latestSaveRevision.current
      setIsSaving(true)
      await queueStorePersistence(next)
      if (revision === latestSaveRevision.current) setIsSaving(false)
      setSelectedDayId(created.scenarios[0].days[0].id)
      setSelectedActivityId(null)
      setModal(null)
      announce("Trip created in your local library.")
    } catch { setModalError("Trip could not be saved. Check available storage.") }
  }

  const exportBackup = () => {
    if (!store) return
    const backup = JSON.stringify(store, null, 2)
    if (new TextEncoder().encode(backup).byteLength > 10_000_000) {
      announce("Backup exceeds the 10 MB import limit. Remove some local photos or trip data before exporting.")
      return
    }
    const blob = new Blob([backup], { type: "application/json" })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = `fieldtrip-${new Date().toISOString().slice(0, 10)}.json`
    anchor.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    announce("Private trip backup exported to this device.")
  }

  const exportEncryptedBackup = async (passphrase: string) => {
    if (!store) return
    try {
      const encrypted = await encryptPrivateBackup(JSON.stringify(store), passphrase)
      const blob = new Blob([encrypted], { type: "application/vnd.fieldtrip.encrypted+json" })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement("a")
      anchor.href = url
      anchor.download = `fieldtrip-${new Date().toISOString().slice(0, 10)}.fieldtrip.enc.json`
      anchor.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      announce("Encrypted private backup exported to this device.")
    } catch (error) {
      announce(error instanceof Error ? error.message : "Encrypted backup could not be created.")
    }
  }

  const syncFamilyCopy = async (credentials: FamilySyncCredentials) => {
    const current = storeRef.current
    if (!current) throw new Error("The local trip library is still loading.")
    if (isFamilySyncing) throw new Error("A family sync is already in progress.")
    setIsFamilySyncing(true)
    try {
      const endpoint = validateFamilySyncEndpoint(credentials.endpoint)
      const result = await syncFamilyStore(current, { ...credentials, endpoint })
      if (result.changedLocal) {
        if (storeRef.current !== current) throw new Error("The local trip changed during family sync. Keep the current copy and sync again.")
        await queueStoreReplacement(result.store)
        pushUndoState(current)
        storeRef.current = result.store
        setStore(result.store)
        const active = result.store.trips.find((trip) => trip.id === result.store.activeTripId)
        setSelectedDayId(active?.scenarios.find((item) => item.id === active.activeScenarioId)?.days[0]?.id ?? null)
        setSelectedActivityId(null)
        setSelectedLegId(null)
      }
      saveFamilySyncCheckpoint(endpoint, result.checkpoint)
      return result.message
    } finally {
      setIsFamilySyncing(false)
    }
  }

  const installImportedStore = async (next: AppStore, successMessage: string) => {
    if (!store) throw new Error("The local trip library is still loading.")
    const currentStore = storeRef.current ?? store
    await queueStoreReplacement(next)
    if (currentStore) pushUndoState(currentStore)
    storeRef.current = next
    setStore(next)
    const active = next.trips.find((trip) => trip.id === next.activeTripId)
    setSelectedDayId(active?.scenarios.find((item) => item.id === active.activeScenarioId)?.days[0]?.id ?? null)
    setSelectedActivityId(null)
    setSelectedLegId(null)
    setMapAllDates(false)
    navigateToSection("plan")
    setSheet("expanded")
    announce(successMessage)
  }

  const importBackup = async (file?: File) => {
    if (!file || !store) return
    const encryptedFile = /\.(?:fieldtrip\.enc\.json|ftbackup)$/i.test(file.name)
    const tripPackageFile = file.name.toLowerCase().endsWith(".zip")
    const maximumBytes = encryptedFile ? 15_000_000 : tripPackageFile ? MAX_TRIP_PACKAGE_BYTES : 10_000_000
    if (file.size > maximumBytes) { announce(`Import stopped: file exceeds the ${encryptedFile ? "15" : tripPackageFile ? "100" : "10"} MB limit.`); return }
    try {
      if (/\.(?:md|markdown)$/i.test(file.name)) {
        const source = await file.text()
        const preview = inspectMarkdownItinerary(source)
        setPendingMarkdownImport({ fileName: file.name, source, preview })
        setModalError("")
        setModal("markdown")
        if (importRef.current) importRef.current.value = ""
        return
      }
      let next: AppStore
      let packageTrip: Trip | null = null
      if (tripPackageFile) {
        packageTrip = importHokkaidoTripZip(new Uint8Array(await file.arrayBuffer()))
        const trips = store.trips.filter((trip) => {
          if (trip.id !== "first-run-trip" || trip.places.length || trip.bookings.length || trip.costs.length || trip.evidence.length) return true
          return trip.scenarios.some((item) => item.days.some((day) => day.activities.length || day.legs.length))
        })
        next = { ...cloneStore(store), activeTripId: packageTrip.id, trips: [...trips, packageTrip] }
      } else {
        const parsed = JSON.parse(await file.text()) as unknown
        if (isEncryptedBackup(parsed)) {
          setPendingEncryptedBackup(file)
          setModalError("")
          setModal("encrypted-backup")
          if (importRef.current) importRef.current.value = ""
          return
        }
        const validated = appStoreSchema.safeParse(parsed)
        if (!validated.success) { announce(`Import rejected: ${validated.error.issues[0]?.message ?? "schema validation failed"}. Existing trips were kept.`); return }
        next = validated.data
      }
      const valid = appStoreSchema.safeParse(next)
      if (!valid.success) { announce(`Import rejected: ${valid.error.issues[0]?.message ?? "schema validation failed"}. Existing trips were kept.`); return }
      next = valid.data
      await installImportedStore(next, packageTrip ? "Trip package imported privately on this device." : "Validated backup imported.")
    } catch (error) {
      announce(error instanceof Error ? `Import rejected: ${error.message}` : "Import rejected. Existing trips were kept.")
    }
    if (importRef.current) importRef.current.value = ""
  }

  const attachSourceFile = async (file?: File) => {
    if (!file || !store || !activeTrip) return
    const isPdf = file.name.toLowerCase().endsWith(".pdf")
    const isZip = file.name.toLowerCase().endsWith(".zip")
    const isGeoJson = file.name.toLowerCase().endsWith(".geojson")
    if (!isPdf && !isZip && !isGeoJson) { announce(activeTrip.locale === "ko" ? "PDF, GeoJSON 장소 원본 또는 지원되는 여행 자료 ZIP을 선택해 주세요." : "Choose a PDF, GeoJSON place source, or supported trip research ZIP."); if (sourceFileRef.current) sourceFileRef.current.value = ""; return }
    const maxBytes = isPdf ? MAX_SOURCE_PDF_BYTES : isGeoJson ? MAX_PLACE_GEOJSON_BYTES : MAX_REFERENCE_PACKAGE_BYTES
    if (file.size > maxBytes) { announce(isPdf ? activeTrip.locale === "ko" ? "PDF 원본 자료는 25MB를 초과할 수 없습니다." : "PDF source exceeds the 25 MB attachment limit." : isGeoJson ? activeTrip.locale === "ko" ? "GeoJSON 장소 원본은 5MB를 초과할 수 없습니다." : "GeoJSON place source exceeds the 5 MB attachment limit." : activeTrip.locale === "ko" ? "참고 자료 ZIP은 300MB를 초과할 수 없습니다." : "Reference ZIP exceeds the 300 MB source attachment limit."); if (sourceFileRef.current) sourceFileRef.current.value = ""; return }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      const attached = isPdf
        ? attachSourcePdf(activeTrip, bytes, file.name)
        : isGeoJson
          ? attachPlaceGeoJsonSource(activeTrip, bytes, file.name)
          : attachHokkaidoReferencePackage(activeTrip, bytes, file.name)
      if (attached.alreadyAttached) {
        announce(activeTrip.locale === "ko"
          ? attached.skippedFiles ? "이 원본 자료는 이미 여행 자료실에 있습니다." : "이 참고 자료 파일은 이미 첨부되었습니다."
          : attached.skippedFiles ? "These source files are already in this trip's library." : "This source file is already attached.")
        return
      }
      const next = cloneStore(store)
      next.trips = next.trips.map((item) => item.id === activeTrip.id ? attached.trip : item)
      const valid = appStoreSchema.safeParse(next)
      if (!valid.success) throw new Error(`Reference package could not be saved: ${valid.error.issues[0]?.message ?? "trip validation failed"}.`)
      const currentStore = storeRef.current ?? store
      await queueStoreReplacement(valid.data)
      if (currentStore) pushUndoState(currentStore)
      storeRef.current = valid.data
      setStore(valid.data)
      announce(activeTrip.locale === "ko" ? `원본 파일 ${attached.addedFiles}개를 이 기기에 첨부했습니다. 일정과 예약은 변경되지 않았습니다.` : `Attached ${attached.addedFiles} source files on this device. The itinerary and bookings were unchanged.`)
    } catch (error) {
      announce(activeTrip.locale === "ko"
        ? "원본 자료를 추가하지 못했습니다. 여행 데이터는 변경되지 않았습니다."
        : error instanceof Error ? `Source file rejected: ${error.message}` : "Source file rejected. The trip was unchanged.")
    } finally {
      if (sourceFileRef.current) sourceFileRef.current.value = ""
    }
  }

  const handleEncryptedBackupImport = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!pendingEncryptedBackup) return
    const passphrase = String(new FormData(event.currentTarget).get("passphrase") ?? "")
    try {
      const plaintext = await decryptPrivateBackup(await pendingEncryptedBackup.text(), passphrase)
      const parsed = JSON.parse(plaintext) as unknown
      const validated = appStoreSchema.safeParse(parsed)
      if (!validated.success) throw new Error(`Decrypted backup failed validation: ${validated.error.issues[0]?.message ?? "schema validation failed"}. Existing trips were kept.`)
      await installImportedStore(validated.data, "Encrypted private backup decrypted and imported on this device.")
      setPendingEncryptedBackup(null)
      setModal(null)
      setModalError("")
    } catch (error) {
      setModalError(error instanceof Error ? error.message : "Encrypted backup could not be opened.")
    }
  }

  const handleMarkdownImport = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!pendingMarkdownImport || !store) return
    const form = new FormData(event.currentTarget)
    try {
      const importedTrip = importMarkdownItinerary(pendingMarkdownImport.source, {
        name: String(form.get("name") ?? ""),
        firstDate: String(form.get("firstDate") ?? ""),
        timezone: String(form.get("timezone") ?? ""),
        fileName: pendingMarkdownImport.fileName,
      })
      const trips = store.trips.filter((trip) => {
        if (trip.id !== "first-run-trip" || trip.places.length || trip.bookings.length || trip.costs.length || trip.evidence.length) return true
        return trip.scenarios.some((item) => item.days.some((day) => day.activities.length || day.legs.length))
      })
      const next = appStoreSchema.parse({ ...cloneStore(store), activeTripId: importedTrip.id, trips: [...trips, importedTrip] })
      const currentStore = storeRef.current ?? store
      await queueStoreReplacement(next)
      if (currentStore) pushUndoState(currentStore)
      storeRef.current = next
      setStore(next)
      setSelectedDayId(importedTrip.scenarios[0].days[0]?.id ?? null)
      setSelectedActivityId(null)
      setSelectedLegId(null)
      setMapAllDates(false)
      navigateToSection("plan")
      setSheet("expanded")
      setModal(null)
      setPendingMarkdownImport(null)
      announce("Markdown itinerary imported as a private draft. Dates and source facts remain yours to verify.")
    } catch (error) {
      setModalError(error instanceof Error ? error.message : "Markdown itinerary could not be imported.")
    }
  }

  const installOfflineMapPack = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const formElement = event.currentTarget
    const form = new FormData(formElement)
    const file = form.get("mapPack")
    const attribution = String(form.get("attribution") ?? "").trim()
    const licenseUrl = String(form.get("licenseUrl") ?? "").trim()
    if (!(file instanceof File) || !file.size) { announce("Choose a PMTiles file to install."); return }
    if (!isOfflineMapPackSizeSupported(file.size)) { announce(`Offline pack rejected: maximum file size is ${maxOfflineMapPackBytes / (1024 * 1024)} MiB.`); return }
    if (!attribution || /[<>]/.test(attribution)) { announce("Enter plain-text map attribution without HTML."); return }
    try {
      if (new URL(licenseUrl).protocol !== "https:") throw new Error("Use an HTTPS license or provider terms page.")
    } catch {
      announce("Enter a valid HTTPS license or provider-terms URL.")
      return
    }
    if (form.get("licensed") !== "on") { announce("Confirm that this pack may be stored and used offline."); return }
    setIsInstallingMapPack(true)
    setMapPackStatus("Checking PMTiles metadata and available storage…")
    try {
      const estimate = await navigator.storage?.estimate()
      if (estimate?.quota && (estimate.usage ?? 0) + file.size > estimate.quota * 0.9) throw new Error("Not enough browser storage is available. Remove stored files or choose a smaller pack.")
      const probe = new File([file], "fieldtrip-pack-probe.pmtiles")
      const archive = new PMTiles(new FileSource(probe))
      const header = await archive.getHeader()
      if (header.specVersion !== 3 || header.numTileEntries === 0) throw new Error("The PMTiles archive is empty or uses an unsupported format version.")
      if (header.minLon < -180 || header.maxLon > 180 || header.minLat < -90 || header.maxLat > 90 || header.minLon > header.maxLon || header.minLat > header.maxLat) throw new Error("The archive has invalid geographic bounds.")
      const metadata = await archive.getMetadata() as { vector_layers?: { id?: string }[] }
      const tileType = header.tileType === TileType.Mvt ? "vector" : [TileType.Png, TileType.Jpeg, TileType.Webp].includes(header.tileType) ? "raster" : null
      if (!tileType) throw new Error("This app supports raster PMTiles and Protomaps-compatible vector PMTiles.")
      if (tileType === "vector") {
        const layers = new Set(metadata.vector_layers?.map((layer) => layer.id).filter((layer): layer is string => Boolean(layer)) ?? [])
        const missingLayers = missingOfflineMapVectorLayers(layers)
        if (missingLayers.length) throw new Error(`Vector pack is missing map source layers required by Fieldtrip: ${missingLayers.join(", ")}.`)
      }
      const zoom = Math.max(header.minZoom, Math.min(header.maxZoom, header.centerZoom))
      const [x, y] = tileCoordinate(header.centerLon, header.centerLat, zoom)
      const sampleTile = await archive.getZxy(zoom, x, y)
      if (!sampleTile?.data.byteLength) throw new Error("The archive contains no readable tile at its declared center.")
      setMapPackStatus("Verifying map pack SHA-256 · 0%")
      const sha256 = await sha256Blob(file, (percent) => setMapPackStatus(`Verifying map pack SHA-256 · ${percent}%`))
      const pack: OfflineMapPack = {
        id: "active", fileName: `fieldtrip-${sha256.slice(0, 16)}.pmtiles`, originalName: file.name.slice(0, 240),
        sizeBytes: file.size, sha256, tileType, bounds: [header.minLon, header.minLat, header.maxLon, header.maxLat],
        center: [header.centerLon, header.centerLat], minZoom: header.minZoom, maxZoom: header.maxZoom,
        attribution: escapeAttribution(attribution), licenseUrl, installedAt: new Date().toISOString(), integrityVersion: 1,
      }
      setMapPackStatus("Saving offline map pack on this device…")
      await saveOfflineMapPack(pack, file, (percent) => setMapPackStatus(`Saving offline map pack · ${percent}%`))
      setOfflineMapPack(pack)
      setDamagedOfflineMapPack(null)
      setMapPackStatus("Offline map pack installed on this device.")
      announce("Offline map pack installed on this device.")
      formElement.reset()
    } catch (error) {
      const message = error instanceof Error ? `Offline pack rejected: ${error.message}` : "Offline pack could not be verified."
      setMapPackStatus(message)
      announce(message)
    } finally {
      setIsInstallingMapPack(false)
    }
  }

  const uninstallOfflineMapPack = async () => {
    await removeOfflineMapPack()
    setOfflineMapPack(null)
    setDamagedOfflineMapPack(null)
    setMapPackStatus("")
    announce("Offline map pack removed from this device.")
  }

  const reportOfflineMapPackError = (pack: OfflineMapPack, message: string) => {
    setOfflineMapPack((current) => current?.sha256 === pack.sha256 ? null : current)
    setDamagedOfflineMapPack(pack)
    setMapPackStatus(message)
  }

  const duplicateTrip = () => {
    if (!store || !activeTrip) return
    const copy = structuredClone(activeTrip)
    copy.id = id()
    copy.name = `${copy.name} copy`
    copy.createdAt = new Date().toISOString()
    copy.baseScenarioId = `baseline:${copy.id}`
    const scenarioIds = new Map(copy.scenarios.map((item) => [item.id, item.id === activeTrip.baseScenarioId ? copy.baseScenarioId : id()]))
    copy.scenarios = copy.scenarios.map((item) => ({ ...item, id: scenarioIds.get(item.id) ?? id(), immutable: item.id === activeTrip.baseScenarioId, parentScenarioId: null }))
    copy.activeScenarioId = scenarioIds.get(activeTrip.activeScenarioId) ?? copy.scenarios[0].id
    const next = cloneStore(store)
    next.trips.push(copy)
    next.activeTripId = copy.id
    commit(next)
    setSelectedDayId(copy.scenarios.find((item) => item.id === copy.activeScenarioId)?.days[0]?.id ?? null)
  }

  const archiveTrip = () => {
    if (!store || !activeTrip) return
    const remaining = store.trips.filter((trip) => trip.id !== activeTrip.id && !trip.archived)
    if (!remaining.length) { announce("Create or restore another trip before archiving this one."); return }
    const next = cloneStore(store)
    const trip = next.trips.find((item) => item.id === activeTrip.id)
    if (trip) trip.archived = true
    next.activeTripId = remaining[0].id
    commit(next)
    const newActive = next.trips.find((item) => item.id === next.activeTripId)
    setSelectedDayId(newActive?.scenarios.find((item) => item.id === newActive.activeScenarioId)?.days[0]?.id ?? null)
  }

  const chooseScenario = (scenarioId: string) => {
    const previous = activeTrip?.scenarios.find((item) => item.id === activeTrip.activeScenarioId)
    const chosen = activeTrip?.scenarios.find((item) => item.id === scenarioId)
    updateTrip((trip) => { if (trip.scenarios.some((item) => item.id === scenarioId)) trip.activeScenarioId = scenarioId })
    if (activeTrip && previous && chosen && chosen.id !== previous.id) scheduleAffectedWalkRoutes(previous, chosen, activeTrip.places, activeTrip.places, activeTrip.id)
    setSelectedActivityId(null)
  }

  const openSelectedActivity = (activity: Activity) => {
    setSelectedActivityId(activity.id)
    setSelectedLegId(null)
    setInspectorOpen(true)
    if (window.matchMedia("(max-width: 720px)").matches) setSheet("full")
  }

  const scrubToTime = (value: number) => {
    setIsTimePlaying(false)
    const next = Math.max(0, Math.min(playbackMax, value))
    playbackTimeRef.current = next
    setScrubTime(next)
    const activePlaybackDay = isTripPlayback ? playbackDays[Math.min(playbackDays.length - 1, Math.floor(next / 1440))] ?? selectedDay : selectedDay
    const activeMinute = isTripPlayback ? next % 1440 : next
    if (!activePlaybackDay) return
    if (isTripPlayback && activePlaybackDay.id !== selectedDay?.id) {
      setSelectedDayId(activePlaybackDay.id)
      setSelectedLegId(null)
      setInspectorOpen(false)
    }
    const timed = activePlaybackDay.activities.flatMap((activity) => activity.status !== "skipped" && activity.targetStart ? [{ activity, value: Number(activity.targetStart.slice(0, 2)) * 60 + Number(activity.targetStart.slice(3)) }] : [])
    const nearest = timed.sort((a, b) => Math.abs(a.value - activeMinute) - Math.abs(b.value - activeMinute))[0]
    if (window.matchMedia("(max-width: 720px)").matches && !hasSelection) {
      setInspectorOpen(false)
      setSheet("compact")
    }
    setSelectedActivityId(nearest?.activity.id ?? null)
    setSelectedLegId(null)
  }

  const changePlaybackScope = (scope: "day" | "trip") => {
    setIsTimePlaying(false)
    const minute = playbackMinute
    const dayIndex = Math.max(0, playbackDays.findIndex((day) => day.id === selectedDay?.id))
    const next = scope === "trip" ? dayIndex * 1440 + minute : minute
    playbackTimeRef.current = next
    setScrubTime(next)
    setPlaybackScope(scope)
    if (scope === "trip" && playbackDays[dayIndex]) setSelectedDayId(playbackDays[dayIndex].id)
  }

  const onSheetPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    dragStart.current = event.clientY
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const onSheetPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragStart.current === null) return
    const delta = event.clientY - dragStart.current
    if (delta < -50) {
      dragStart.current = null
      setSheet((value) => value === "compact" ? "expanded" : "full")
    } else if (delta > 50) {
      dragStart.current = null
      setSheet((value) => value === "full" ? "expanded" : "compact")
    }
  }
  const onSheetPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragStart.current === null) return
    const delta = event.clientY - dragStart.current
    if (delta < -50) setSheet((value) => value === "compact" ? "expanded" : "full")
    if (delta > 50) setSheet((value) => value === "full" ? "expanded" : "compact")
    dragStart.current = null
  }
  const onSheetPointerCancel = () => { dragStart.current = null }

  if (bootError) return <main className="fatal-state"><h1>Fieldtrip could not open</h1><p>{bootError}</p><button className="plain-button" onClick={exportBackup}>Export recovery copy</button></main>
  if (!store || !activeTrip || !scenario || !selectedDay) return <main className="loading-state"><span className="loading-mark">F</span><p>Opening your trip…</p></main>

  const t = (key: LabelKey) => label(activeTrip.locale, key)
  const mapDays = mapAllDates ? shownDays : []
  const hasSelection = Boolean((selectedActivity || selectedLeg) && inspectorOpen)
  const tripOptions = store.trips.filter((trip) => !trip.archived)

  return <div className={`app-shell ${isDark ? "is-dark" : ""}`} data-section={section} data-sheet={sheet} data-coordinate-pick={coordinatePickPlaceId ? "true" : "false"}>
    <header className="topbar">
      <button type="button" className="brand" onClick={() => { navigateToSection("plan"); setSelectedActivityId(null) }}><span className="brand-mark" aria-hidden="true">f.</span><span className="brand-wordmark">fieldtrip</span></button>
      <div className="trip-select-wrap">
        <select aria-label={t("library")} value={activeTrip.id} onChange={(event) => selectTrip(event.target.value)}>
          {tripOptions.map((trip) => <option key={trip.id} value={trip.id}>{trip.name}</option>)}
        </select>
        <ChevronDown size={14} aria-hidden="true" />
      </div>
      <div className="topbar-actions">
        <button type="button" className="icon-button hide-mobile" aria-label="Undo last change" title="Undo" onClick={undo}><Undo2 size={16} /></button>
        <button type="button" className="icon-button" aria-label={t("theme")} title={t("theme")} onClick={() => setTheme(theme === "system" ? "light" : theme === "light" ? "dark" : "system")}>
          {theme === "dark" ? <Moon size={16} /> : theme === "light" ? <Sun size={16} /> : <Settings2 size={16} />}
        </button>
        <button type="button" className="language-button" aria-label={`${t("language")} · ${activeTrip.locale === "en" ? "KO" : "EN"}`} onClick={() => updateTrip((trip) => { trip.locale = trip.locale === "en" ? "ko" : "en" }, false)}>{activeTrip.locale === "en" ? "KO" : "EN"}</button>
        {appUpdateReady && <Button className="update-action" size="sm" variant="outline" aria-label={activeTrip.locale === "ko" ? "Fieldtrip 업데이트 적용" : "Reload to update"} title={activeTrip.locale === "ko" ? "Fieldtrip 업데이트 적용" : "Reload to update"} onClick={() => window.location.reload()}><RefreshCw size={13} /><span>{activeTrip.locale === "ko" ? "업데이트" : "Update"}</span></Button>}
        <span className="save-status" data-state={!isOnline ? "offline" : isSaving ? "saving" : "saved"}>{!isOnline ? <span className="offline-label">{t("offline")}</span> : isSaving ? "Saving…" : t("private")}</span>
      </div>
    </header>

    <div className={`workspace ${hasSelection ? "has-inspector" : ""}`}>
      <aside id="plan-pane" className={`plan-pane ${section === "today" || section === "bookings" || section === "more" ? "pane-special" : ""}`} aria-label={t("itinerary")}>
        <div className="sheet-grip" onPointerDown={onSheetPointerDown} onPointerMove={onSheetPointerMove} onPointerUp={onSheetPointerUp} onPointerCancel={onSheetPointerCancel} role="separator" aria-orientation="horizontal" aria-valuemin={0} aria-valuemax={2} aria-valuenow={sheet === "compact" ? 0 : sheet === "expanded" ? 1 : 2} aria-controls="plan-pane" aria-label="Drag to resize itinerary sheet" tabIndex={0} onKeyDown={(event) => { if (event.key === "ArrowUp") setSheet((value) => value === "compact" ? "expanded" : "full"); if (event.key === "ArrowDown") setSheet((value) => value === "full" ? "expanded" : "compact") }}><span /></div>
        {section === "plan" || section === "map" ? <>
          <div className="plan-heading">
            <div className="plan-title-row"><h1>{activeTrip.name}</h1><button type="button" className="icon-button quiet" aria-label={activeTrip.locale === "ko" ? "여행 도구 및 보관함" : "Trip tools and library"} title={activeTrip.locale === "ko" ? "여행 도구 및 보관함" : "Trip tools and library"} onClick={() => navigateToSection("more")}><MoreHorizontal size={18} /></button></div>
            <p>{activeTrip.locale === "ko" ? `${days.length}일` : `${days.length} ${days.length === 1 ? "day" : "days"}`} · {activeTrip.timezone} · <span className="local-pill">{t("private")}</span></p>
          </div>
          <nav className="date-strip" aria-label={t("days")}>
            {days.map((day, index) => {
              const dayLabel = activeTrip.locale === "ko" ? `일 ${index + 1}` : `DAY ${String(index + 1).padStart(2, "0")}`
              const dateLabel = compactDate(day.date, activeTrip.locale)
              return <button type="button" aria-describedby={`trip-date-description-${index}`} aria-current={day.id === selectedDay.id ? "date" : undefined} className={`date-chip ${day.id === selectedDay.id ? "active" : ""}`} key={day.id} onClick={() => {
                setSelectedDayId(day.id)
                setMapAllDates(false)
                setPlaybackScope("day")
                const minute = isTripPlayback ? playbackMinute : scrubTime % 1440
                playbackTimeRef.current = minute
                setScrubTime(minute)
                setIsTimePlaying(false)
                setSelectedLegId(null)
                setSelectedActivityId(null)
                setInspectorOpen(false)
                if (section === "map" && window.matchMedia("(max-width: 720px)").matches) setSheet("compact")
              }}>
                <span>{dayLabel}</span><strong>{dateLabel}</strong>
              </button>
            })}
            {days.map((day, index) => <span className="visually-hidden" id={`trip-date-description-${index}`} key={`description-${day.id}`}>{fullDate(day.date, activeTrip.locale)}</span>)}
            {days.length > 1 && <button type="button" className={`date-chip all-days ${mapAllDates ? "active" : ""}`} onClick={() => setMapAllDates((value) => !value)} aria-pressed={mapAllDates}>{t("allDates")}</button>}
          </nav>
          <div className="plan-body">
            <div className="day-heading-row">
              <div><div className="eyebrow">{shortDate(selectedDay.date, activeTrip.locale)}</div><h2>{selectedDay.label}</h2></div>
              {days.some((day) => day.activities.length > 0) && <select className="scenario-select" aria-label={t("scenario")} value={scenario.id} onChange={(event) => chooseScenario(event.target.value)}>
                {activeTrip.scenarios.map((item) => <option key={item.id} value={item.id}>{item.immutable ? t("maximumPlan") : item.name}</option>)}
              </select>}
            </div>
            {selectedDay.activities.length > 0 && <>
            <div className="day-metrics" aria-label="Day overview">
              <div><strong>{selectedDay.activities.filter((activity) => activity.status !== "skipped").length}</strong><span>{activeTrip.locale === "ko" ? "활동" : "activities"}</span></div>
              <div><strong>{selectedDay.legs.filter((leg) => leg.segments.some((segment) => segment.geometry)).length}</strong><span>{activeTrip.locale === "ko" ? "경로 참조" : "route refs"}</span></div>
              <div><strong>{schedule.issues.filter((issue) => issue.severity === "blocking").length + schedule.issues.filter((issue) => issue.severity === "unknown").length}</strong><span>{t("gaps")}</span></div>
            </div>
            <details className="readiness-panel">
              <summary>
                <span className="readiness-title"><CircleHelp size={14} /> {t("issues")}</span>
                <span className="readiness-counts">
                  <span>{readinessCounts.blocking} {activeTrip.locale === "ko" ? "차단" : "blocking"}</span>
                  <span>{readinessCounts.unknown} {activeTrip.locale === "ko" ? "미확인" : "unknown"}</span>
                  {readinessCounts.warning > 0 && <span>{readinessCounts.warning} {activeTrip.locale === "ko" ? "참고" : "notes"}</span>}
                </span>
              </summary>
              {readinessIssues.length === 0 ? <p>{t("noIssues")}</p> : <ul>
                {readinessIssues.map((issue) => <li key={issue.id}>
                  <span className={`issue-severity severity-${issue.severity}`}>{scheduleIssueSeverityLabel(issue.severity, activeTrip.locale)}</span>
                  <span>{scheduleIssueMessage(issue, selectedDay, activeTrip.locale)}</span>
                </li>)}
              </ul>}
            </details>
            <div className="plan-actions">
              <Button className="desktop-today" size="sm" variant="outline" onClick={() => navigateToSection("today")}><Compass size={14} /> {t("today")}</Button>
              <Button size="sm" variant="outline" onClick={() => { setModal("scenario"); setModalError("") }}><Flag size={14} /> {t("branch")}</Button>
              <Button className="undo-action" size="sm" variant="outline" onClick={undo}><Undo2 size={14} /> Undo</Button>
              <Button size="sm" variant="outline" aria-label={t("reviewChanges")} onClick={() => setDiffOpen((value) => !value)}><span className="diff-dot" /> {activeTrip.locale === "ko" ? "변경" : "Changes"}</Button>
            </div>
            </>}
            <MlitRailDayReview tripId={activeTrip.id} scenarioId={scenario.id} days={days} places={activeTrip.places} locale={activeTrip.locale} immutable={scenario.immutable} onApplyBatch={saveMlitRailTripBatch} />
            {diffOpen && <section className="diff-panel" aria-label={t("reviewChanges")}>
              <div className="section-head"><h3>{t("reviewChanges")}</h3><button className="text-button" onClick={() => setDiffOpen(false)}>{t("close")}</button></div>
              <p>{scenario.immutable ? t("baseline") : `${scenario.name} · ${[
                stopChangeCount > 0 ? (activeTrip.locale === "ko" ? `일정 ${stopChangeCount}개` : `${stopChangeCount} stop changes`) : "",
                routeChangeCount > 0 ? (activeTrip.locale === "ko" ? `경로 ${routeChangeCount}개` : `${routeChangeCount} route changes`) : "",
              ].filter(Boolean).join(" · ") || (activeTrip.locale === "ko" ? "기준 일정과 동일" : "No changes from baseline")}`}</p>
              {scenario.conditionalPlanId && activeTrip.conditionalPlans?.find((item) => item.id === scenario.conditionalPlanId) && <div className="scenario-context">
                {(() => {
                  const conditional = activeTrip.conditionalPlans!.find((item) => item.id === scenario.conditionalPlanId)!
                  return <><strong>{activeTrip.locale === "ko" ? "대안 조건" : "Alternative condition"} · {conditional.trigger}</strong><span>{conditional.action}</span>{conditional.preserve.length > 0 && <small>{activeTrip.locale === "ko" ? "유지할 항목" : "Keep in plan"}: {conditional.preserve.join(" · ")}</small>}</>
                })()}
              </div>}
              {scenario.immutable ? <small>{activeTrip.locale === "ko" ? "기준 일정은 보존됩니다. 시나리오를 만들어 비교하세요." : "The original plan stays untouched. Create a scenario to compare changes."}</small> : <>
                {diff.changed.slice(0, 4).map(({ baseline, current }) => <div className="diff-row" key={baseline.id}><span>{activityName(baseline, activeTrip.locale)}</span><strong>{activityChangeSummary(baseline, current, activeTrip.locale)}</strong></div>)}
                {diff.added.map((activity) => <div className="diff-row" key={activity.id}><span>{activityName(activity, activeTrip.locale)}</span><strong>Added</strong></div>)}
                {diff.removed.map((activity) => <div className="diff-row" key={activity.id}><span>{activityName(activity, activeTrip.locale)}</span><strong>Removed</strong></div>)}
                {routeChangeRows.slice(0, 4).map((route) => <div className="diff-row" key={route.key}><span><small>{route.day}</small>{route.label}</span><strong>{route.summary}</strong></div>)}
                {routeChangeRows.length > 4 && <details className="diff-more-routes"><summary>{activeTrip.locale === "ko" ? `경로 변경 ${routeChangeRows.length - 4}개 더 보기` : `Show ${routeChangeRows.length - 4} more route changes`}</summary>
                  {routeChangeRows.slice(4).map((route) => <div className="diff-row" key={route.key}><span><small>{route.day}</small>{route.label}</span><strong>{route.summary}</strong></div>)}
                </details>}
                {!stopChangeCount && !routeChangeCount && <small>{activeTrip.locale === "ko" ? "기준 일정과 차이가 없습니다." : "No changes from the baseline."}</small>}
                <button className="text-button" onClick={() => { chooseScenario(activeTrip.baseScenarioId); setDiffOpen(false) }}><RotateCcw size={13} /> {t("restoreBaseline")}</button>
              </>}
            </section>}
            {(section === "plan" || section === "map") && selectedDay.activities.length > 0 && <div className="timeline-toolbar">
              <label className="search-field"><Search size={14} /><input aria-label={t("search")} value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t("search")} /></label>
              <button className="icon-button quiet" type="button" title={t("addActivity")} aria-label={t("addActivity")} onClick={() => setModal("activity")}><Plus size={18} /></button>
            </div>}
            {(section === "plan" || section === "map") && <div className="timeline" aria-label={t("itinerary")}>
              {visibleActivities.map((activity, index) => {
                const previous = [...selectedDay.activities.slice(0, selectedDay.activities.indexOf(activity))].reverse().find((item) => item.status !== "skipped")
                const leg = previous ? selectedDay.legs.find((item) => item.fromActivityId === previous.id && item.toActivityId === activity.id) : null
                const segment = leg?.segments.find((item) => item.departure || item.arrival) ?? leg?.segments[0]
                const routeTiming = leg ? connectionTiming(selectedDay, leg) : null
                const routeEvidence = [...new Set(leg?.segments.map((item) => routeSegmentGeometryLabel(item, activeTrip.locale)) ?? [])].join(" · ")
                const selected = activity.id === selectedActivityId
                return <div className="timeline-group" key={activity.id}>
                  {previous && previous.kind !== "transport" && activity.kind !== "transport" && <button className={[
                    "route-row",
                    leg?.id === selectedLegId && "is-selected",
                    leg?.reconnectRequired && "is-unknown",
                  ].filter(Boolean).join(" ")} data-leg-id={leg?.id} type="button" onClick={() => { setSelectedLegId(leg?.id ?? null); setSelectedActivityId(activity.id); setSelectedSegmentId(null); setInspectorOpen(true) }}>
                    <span className="route-glyph" aria-hidden="true">{leg?.segments.some((item) => item.kind === "walk") ? <Footprints size={16} strokeWidth={1.8} /> : <ArrowUpRight size={16} strokeWidth={1.8} />}</span>
                    <span><strong>{routeJourneyLabel(leg?.segments ?? [], activeTrip.locale)}</strong><small>{routeTiming?.departure && routeTiming.arrival ? `${routeTiming.timingSource === "planned" ? "Plan " : ""}${routeTiming.departure} → ${routeTiming.arrival}` : `${segment?.departure ?? "—"} → ${segment?.arrival ?? "—"}`} · {routeTiming?.durationMinutes === null || !routeTiming ? t("unknown") : `${Math.round(routeTiming.durationMinutes)} min ${leg?.segments.some((item) => item.durationStatus === "estimate") ? "ref" : ""}`}</small></span>
                    <span className="route-evidence">{leg?.reconnectRequired ? t("routeUnknown") : routeEvidence || t("unsourced")}</span>
                  </button>}
                  <article className={["activity-card", selected && "is-selected", activity.status === "skipped" && "is-skipped"].filter(Boolean).join(" ")} data-activity-id={activity.id} data-priority={activity.priorityEvidenceStatus === "unknown" ? "unknown" : activity.priority} data-status={activity.status}>
                    <button className="activity-main" type="button" onClick={() => openSelectedActivity(activity)} aria-expanded={selected}>
                      <span className="activity-index" style={{ "--day-accent": routePaletteColor(activeDateIndex) } as CSSProperties}>{String(index + 1).padStart(2, "0")}</span>
                      <span className="activity-copy"><span className="activity-time">{itineraryTime(activity, activeTrip.locale)}</span><strong>{activityName(activity, activeTrip.locale)}</strong><span className="activity-meta"><span>{statusLabel(activity, activeTrip.locale)}</span><i /> <span>{durationSummary(activity, activeTrip.locale)}</span></span></span>
                      <span className={`priority-mark priority-${activity.priorityEvidenceStatus === "unknown" ? "unknown" : activity.priority}`} aria-label={statusLabel(activity, activeTrip.locale)} />
                    </button>
                    <div className="activity-actions">
                      {activity.status === "skipped" ? <button type="button" className="text-button" onClick={() => handleActivityStatus(activity, "planned")}><RotateCcw size={13} /> {t("restore")}</button> : <>
                        <button type="button" className="icon-button tiny" aria-label={t("moveUp")} title={t("moveUp")} disabled={activity.fixed || index === 0} onClick={() => handleMove(activity, -1)}><ArrowUp size={14} /></button>
                        <button type="button" className="icon-button tiny" aria-label={t("moveDown")} title={t("moveDown")} disabled={activity.fixed || index === selectedDay.activities.length - 1} onClick={() => handleMove(activity, 1)}><ArrowDown size={14} /></button>
                        <button type="button" className="text-button" onClick={() => handleActivityStatus(activity, "skipped")}>{t("skip")}</button>
                        {activity.priority === "optional" && activity.priorityEvidenceStatus !== "unknown" && !activity.fixed && <button type="button" className="text-button" onClick={() => { setPendingReplace(activity.id); setModal("replace") }}>{activeTrip.locale === "ko" ? "대체" : "Replace"}</button>}
                        <button type="button" className="icon-button tiny done-action" aria-label={t("done")} title={t("done")} onClick={() => handleActivityStatus(activity, "done")}><Check size={14} /></button>
                      </>}
                    </div>
                  </article>
                </div>
              })}
              {visibleActivities.length === 0 && (selectedDay.activities.length === 0 && !search ? <section className="empty-state empty-itinerary" data-testid="empty-itinerary">
                <strong>{activeTrip.locale === "ko" ? "여행을 여기서 시작하세요" : "Start your trip here"}</strong>
                <p>{activeTrip.locale === "ko" ? "첫 장소를 추가하거나 기존 일정을 가져오세요. 날짜와 운영 정보는 확인된 내용만 표시됩니다." : "Add a first stop or import a plan you already have. Dates and operating details stay yours to verify."}</p>
                <div className="empty-state-actions">
                  <Button size="sm" onClick={() => { setModalError(""); setModal("activity") }}><Plus size={14} /> {activeTrip.locale === "ko" ? "첫 장소 추가" : "Add first stop"}</Button>
                  <Button size="sm" variant="outline" onClick={() => importRef.current?.click()}>{activeTrip.locale === "ko" ? "일정 가져오기" : "Import itinerary"}</Button>
                </div>
              </section> : <div className="empty-state">{activeTrip.locale === "ko" ? "검색 결과가 없습니다." : "No matching activities."}</div>)}
              {selectedDay.activities.length > 0 && <Button className="add-activity-button" variant="outline" onClick={() => { setModalError(""); setModal("activity") }}><Plus size={15} /> {t("addActivity")}</Button>}
              {dropCandidates.length > 0 && <div className="drop-first"><Heart size={14} /><span>{activeTrip.locale === "ko" ? "일정이 길어지면 먼저 검토할 활동 · 선택 사항 우선" : "If the day runs long, review in this order · optional first"}</span><ol>{dropCandidates.slice(0, 3).map((activity, rank) => <li key={activity.id}><span>{rank + 1}</span><strong>{activityName(activity, activeTrip.locale)}</strong><small>{statusLabel(activity, activeTrip.locale)}{activity.targetStart ? ` · ${activity.targetStart}` : ""}</small></li>)}</ol></div>}
            </div>}
          </div>
        </> : section === "today" ? <TodayPanel day={selectedDay} activity={nextActivity} directionsHref={nextDirectionsUrl} locale={activeTrip.locale} onSelect={openSelectedActivity} onDone={(activity) => handleActivityStatus(activity, "done")} onDelay={handleDelay} onSkip={(activity) => handleActivityStatus(activity, "skipped")} />
          : section === "bookings" ? <BookingsPanel trip={activeTrip} locale={activeTrip.locale} onAddBooking={() => setModal("booking")} onAddCost={() => setModal("cost")} totals={knownTotals} unknownCount={unknownCostCount} />
            : <LazyPanelErrorBoundary locale={activeTrip.locale}><Suspense fallback={<div className="panel-loading" role="status">{activeTrip.locale === "ko" ? "여행 도구 불러오는 중…" : "Loading trip tools…"}</div>}><MorePanel trip={activeTrip} store={store} locale={activeTrip.locale} day={selectedDay} offlineMapPack={offlineMapPack} damagedOfflineMapPack={damagedOfflineMapPack} mapPackStatus={mapPackStatus} isInstallingMapPack={isInstallingMapPack} isFamilySyncing={isFamilySyncing} onFamilySync={syncFamilyCopy} onInstallMapPack={installOfflineMapPack} onRemoveMapPack={() => void uninstallOfflineMapPack()} onNew={() => { setModal("trip"); setModalError("") }} onDuplicate={duplicateTrip} onArchive={archiveTrip} onRenameTrip={(name) => updateTrip((currentTrip) => { currentTrip.name = name })} onExport={exportBackup} onExportEncrypted={(passphrase) => void exportEncryptedBackup(passphrase)} onImport={() => importRef.current?.click()} onImportLocalRouteReferences={importLocalRouteReferences} onAddSourceFile={() => sourceFileRef.current?.click()} onPrint={() => window.print()} onTheme={setTheme} theme={theme} routeProviderEndpoint={routeProviderEndpoint} autoRefreshWalkRoutes={autoRefreshWalkRoutes} onSetAutoRefreshWalkRoutes={saveAutoRefreshWalkRoutePreference} onBuildWalkingRoutes={buildSelectedWalkRoutes} onSavePlaceResolutions={saveResolvedPlaceCandidates} onSaveRouteProviderEndpoint={saveRouteProviderEndpoint} onExploreAlternative={(plan) => { setPendingAlternative(plan.id); setModalError(""); setModal("alternative") }} onClearToast={clearToast} onReady={setMorePanelReady} /> </Suspense></LazyPanelErrorBoundary>}
        {!hasSelection && toast && <div className="toast-message" role="status">{toast}</div>}
      </aside>

      <main className="map-region" aria-label={t("map")}>
        <Suspense fallback={<div className="map-loading" role="status">Loading map renderer…</div>}><MapCanvas key={`${offlineMapPack?.sha256 ?? "local-map"}:${onlineBasemap}`} day={selectedDay} playbackDay={playbackDay} contextDays={days} allDays={section !== "today" && mapAllDates ? mapDays : undefined} comparisonDays={comparisonDays} layoutKey={section} places={activeTrip.places} selectedActivityId={mapSelectedActivityId} selectedLegId={selectedLegId} selectedSegmentId={focusedSegmentId} playbackTime={playbackMinute} dark={isDark} locale={activeTrip.locale} offlineMapPack={offlineMapPack} onlineBasemap={onlineBasemap} coordinatePicking={Boolean(coordinatePickPlaceId && (offlineMapPack || onlineBasemap))} previewCoordinate={pendingMapCoordinate} onOfflinePackError={reportOfflineMapPackError} onPickCoordinate={(coordinate) => setPendingMapCoordinate(coordinate)} onMapCenterChange={setMapCenter} onOpenOfflineMaps={openOfflineMapTools} onVisibleDaysChange={(sourceKey, dayIds) => setMapVisibleDayFilter((current) => current?.sourceKey === sourceKey && current.dayIds.length === dayIds.length && current.dayIds.every((id, index) => id === dayIds[index]) ? current : { sourceKey, dayIds })} onSelectDay={(dayId) => {
          setSelectedDayId(dayId)
          setSelectedLegId(null)
          setSelectedActivityId(null)
          setSelectedSegmentId(null)
          setInspectorOpen(false)
          if (section === "map" && window.matchMedia("(max-width: 720px)").matches) setSheet("compact")
        }} onSelectActivity={(activityId, ownerDayId) => { if (ownerDayId) setSelectedDayId(ownerDayId); setSelectedActivityId(activityId); setSelectedLegId(null); setSelectedSegmentId(null); setInspectorOpen(true) }} onSelectLeg={(legId, ownerDayId) => { if (ownerDayId) setSelectedDayId(ownerDayId); setSelectedLegId(legId); setSelectedSegmentId(null); const leg = (ownerDayId ? days.find((item) => item.id === ownerDayId) : selectedDay)?.legs.find((item) => item.id === legId); if (leg) setSelectedActivityId(leg.toActivityId); setInspectorOpen(true) }} onSelectSegment={selectJourneySegment} /></Suspense>
        {damagedOfflineMapPack && (section === "map" || section === "plan") && <div className="map-pack-alert" role="alert" data-testid="offline-map-recovery"><span>{activeTrip.locale === "ko" ? "오프라인 지도를 복구해야 합니다. 여행 일정은 계속 사용할 수 있습니다." : "Offline map needs repair. Your itinerary remains available."}</span><Button size="sm" variant="outline" onClick={() => navigateToSection("more")}>{activeTrip.locale === "ko" ? "복구" : "Repair"}</Button><Button size="sm" variant="outline" onClick={() => void uninstallOfflineMapPack()}>{activeTrip.locale === "ko" ? "지도 제거" : "Remove map"}</Button></div>}
        {coordinatePickPlaceId && <section className="map-pick-banner" role="region" aria-label={activeTrip.locale === "ko" ? "지도 점 선택" : "Pick a map point"}>
          <div className="map-pick-copy"><strong>{pendingMapCoordinate ? (activeTrip.locale === "ko" ? "이 점을 저장할까요?" : "Save this point?") : (activeTrip.locale === "ko" ? "지도에서 점 선택" : "Choose a point on the map")}</strong><span>{pendingMapCoordinate ? (activeTrip.locale === "ko" ? "추정 대표 지점 · 장소 입구 확인 안 됨" : "Estimated representative point · entrance not confirmed") : offlineMapPack || onlineBasemap ? (activeTrip.locale === "ko" ? "눌러 위치를 선택하거나 지도 중심 사용을 누르세요. 저장 시 추정치로 표시됩니다." : "Tap the map, or choose its center with the button. The point is saved as an estimate.") : (activeTrip.locale === "ko" ? "오프라인 팩을 설치하거나 온라인 지도를 불러오세요. 온라인 지도는 보이는 영역을 지도 제공자와 공유하며 일정은 기기에 남습니다." : "Install an offline pack or load an online map. The online map provider receives the visible map area; trip records stay on this device.")}</span>
            {pendingMapCoordinate && <output>{Math.abs(pendingMapCoordinate[1]).toFixed(5)}° {pendingMapCoordinate[1] >= 0 ? "N" : "S"} · {Math.abs(pendingMapCoordinate[0]).toFixed(5)}° {pendingMapCoordinate[0] >= 0 ? "E" : "W"}</output>}
          </div>
          <div className="map-pick-actions">
            {pendingMapCoordinate ? <><Button type="button" size="sm" onClick={savePickedCoordinate}><Check size={14} />{activeTrip.locale === "ko" ? "추정치로 저장" : "Save estimate"}</Button><Button type="button" size="sm" variant="outline" onClick={() => setPendingMapCoordinate(null)}>{activeTrip.locale === "ko" ? "다시 선택" : "Choose again"}</Button></> : offlineMapPack || onlineBasemap ? <Button type="button" size="sm" variant="outline" disabled={!mapCenter} onClick={() => { if (mapCenter) setPendingMapCoordinate(mapCenter) }}><MapPin size={14} />{activeTrip.locale === "ko" ? "지도 중심 사용" : "Choose map center"}</Button> : <Button type="button" size="sm" onClick={() => setOnlineBasemap(true)}>{activeTrip.locale === "ko" ? "온라인 지도 불러오기" : "Load online map"}</Button>}
            <Button type="button" size="sm" variant="ghost" onClick={() => { setCoordinatePickPlaceId(null); setPendingMapCoordinate(null); navigateToSection("plan"); setSheet("expanded"); setInspectorOpen(true) }}><X size={14} />{activeTrip.locale === "ko" ? "취소" : "Cancel"}</Button>
          </div>
        </section>}
        {(section === "map" || section === "plan") && <>
        <div className="map-top-controls">
          <div className="map-scope-switch"><button type="button" className={!mapAllDates ? "active" : ""} onClick={() => { setMapAllDates(false); setPlaybackScope("day"); const minute = isTripPlayback ? playbackMinute : scrubTime % 1440; playbackTimeRef.current = minute; setScrubTime(minute); setIsTimePlaying(false) }}>{t("dayMap")}</button><button type="button" className={mapAllDates ? "active" : ""} onClick={() => setMapAllDates(true)}>{t("tripMap")}</button></div>
          <div className="map-status-pills">
            {scenario && comparisonChoices.length > 0 && <>
              <button type="button" className={`map-provider-pill baseline-toggle${comparisonScenario ? " active" : ""}`} data-testid="baseline-map-toggle" aria-pressed={Boolean(comparisonScenario)} onClick={() => {
                if (comparisonScenario) setMapComparisonScenarioId(null)
                else setMapComparisonScenarioId((baselineScenario && baselineScenario.id !== scenario.id ? baselineScenario.id : comparisonChoices[0]?.id) ?? null)
              }}><i aria-hidden="true" />{comparisonScenario
                ? comparisonScenario.id === baselineScenario?.id
                  ? (activeTrip.locale === "ko" ? "기준안 표시 중" : "Baseline on")
                  : (activeTrip.locale === "ko" ? "다른 시나리오 비교 중" : "Comparing another plan")
                : baselineScenario && baselineScenario.id !== scenario.id
                  ? (activeTrip.locale === "ko" ? "기준안 비교" : "Compare baseline")
                  : (activeTrip.locale === "ko" ? "다른 시나리오 비교" : "Compare another plan")}</button>
              {comparisonChoices.length > 1 && <select className="map-comparison-select" data-testid="map-comparison-scenario" aria-label={t("compareWith")} value={comparisonScenario?.id ?? ""} onChange={(event) => setMapComparisonScenarioId(event.target.value || null)}>
                <option value="">{activeTrip.locale === "ko" ? "비교 끔" : "No comparison"}</option>
                {comparisonChoices.map((item) => <option key={item.id} value={item.id}>{item.immutable ? t("maximumPlan") : item.name}</option>)}
              </select>}
            </>}
            {offlineMapPack ? <span className="map-provider-pill"><Compass size={13} /> {activeTrip.locale === "ko" ? "오프라인 지역 팩" : "Offline regional pack"}</span> : <button type="button" className="map-provider-pill" aria-describedby="map-provider-note" onClick={() => setOnlineBasemap((enabled) => !enabled)}><Compass size={13} /> {onlineBasemap ? "OpenFreeMap · online" : (activeTrip.locale === "ko" ? "온라인 지도 불러오기" : "Load online map")}</button>}
            <span className="route-day-legend"><i style={{ backgroundColor: routePaletteColor(activeDateIndex) }} /> {shortDate(selectedDay.date, activeTrip.locale)}</span>
          </div>
        </div>
        {!offlineMapPack && <div className="map-provider-note" id="map-provider-note" role="note">
          <span className="map-provider-note-full">{onlineBasemap ? activeTrip.locale === "ko" ? "OpenFreeMap이 현재 지도 영역을 받습니다. 여행 정보는 기기에 남습니다." : "OpenFreeMap receives the map area in view. Trip details stay on this device." : activeTrip.locale === "ko" ? "여행 정보는 이 기기에 남습니다. 온라인 지도를 불러오면 현재 보이는 영역이 타일 서버에 전달됩니다." : "Trip details stay on this device. Loading online tiles shares the visible map area with the tile provider."}</span>
          <span className="map-provider-note-compact">{activeTrip.locale === "ko" ? onlineBasemap ? "OpenFreeMap은 현재 지도 영역만 받습니다. 여행 정보는 기기에 남습니다." : "온라인 지도는 OpenFreeMap에 현재 영역만 전달합니다. 여행 정보는 기기에 남습니다." : onlineBasemap ? "OpenFreeMap receives this map area only. Trip details stay here." : "Loading OpenFreeMap shares this map area only. Trip details stay here."}</span>
          <span className="map-provider-note-narrow">{activeTrip.locale === "ko" ? "OpenFreeMap: 현재 지도 영역만 공유." : "OpenFreeMap gets this map area only."}</span>
          {" "}<a href="https://openfreemap.org/privacy/" target="_blank" rel="noopener noreferrer"><span className="map-provider-note-privacy-full">{activeTrip.locale === "ko" ? "개인정보 및 이용 약관 ↗" : "Privacy and terms ↗"}</span><span className="map-provider-note-privacy-narrow">{activeTrip.locale === "ko" ? "개인정보 ↗" : "Privacy ↗"}</span></a>
        </div>}
        {(isTripPlayback ? playbackDays.some((day) => day.activities.length > 0) : selectedDay.activities.length > 0) && <div className="time-scrubber" data-playback-scope={isTripPlayback ? "trip" : "day"}>
          {mapAllDates && days.length > 1 && <div className="playback-scope-switch" role="group" aria-label={activeTrip.locale === "ko" ? "재생 범위" : "Playback scope"}>
            <button type="button" data-testid="playback-scope-day" aria-pressed={playbackScope === "day"} className={playbackScope === "day" ? "active" : ""} onClick={() => changePlaybackScope("day")}>{activeTrip.locale === "ko" ? "하루" : "Day"}</button>
            <button type="button" data-testid="playback-scope-trip" aria-pressed={playbackScope === "trip"} className={playbackScope === "trip" ? "active" : ""} onClick={() => changePlaybackScope("trip")}>{activeTrip.locale === "ko" ? "전체 여행" : "Trip"}</button>
          </div>}
          <div className="scrubber-heading"><span><Clock3 size={14} /><span className="scrubber-label-full">{t("timeScrub")}</span><span className="scrubber-label-short">{t("timeShort")}</span></span><strong data-testid="playback-position-label">{isTripPlayback ? `${playbackDay?.label ?? ""} · ` : ""}{clockValue(playbackMinute)}</strong><button type="button" className="scrubber-play" aria-label={isTimePlaying ? (activeTrip.locale === "ko" ? "재생 일시정지" : "Pause route playback") : (activeTrip.locale === "ko" ? "계획 경로 재생" : "Play planned route")} title={isTimePlaying ? (activeTrip.locale === "ko" ? "일시정지" : "Pause") : (activeTrip.locale === "ko" ? "재생" : "Play")} onClick={() => { if (!isTimePlaying && window.matchMedia("(max-width: 720px)").matches && !hasSelection) { setInspectorOpen(false); setSheet("compact") } if (!isTimePlaying && scrubTime >= playbackMax) { const start = 0; playbackTimeRef.current = start; setScrubTime(start); if (isTripPlayback && playbackDays[0]) { setSelectedDayId(playbackDays[0].id); setSelectedActivityId(null); setSelectedLegId(null) } } if (!isTimePlaying) setSelectedLegId(null); setIsTimePlaying((playing) => !playing) }}>{isTimePlaying ? <Pause size={13} /> : <Play size={13} />}</button></div>
          <input type="range" min={0} max={playbackMax} step={15} value={Math.min(playbackMax, scrubTime)} aria-label={isTripPlayback ? (activeTrip.locale === "ko" ? "여행 전체 재생 위치" : "Trip playback position") : t("timeScrub")} aria-valuetext={isTripPlayback ? `${playbackDay?.label ?? ""} · ${clockValue(playbackMinute)}` : clockValue(playbackMinute)} onChange={(event) => scrubToTime(Number(event.target.value))} />
          <small>{t("plannedOnly")}{isTripPlayback ? (activeTrip.locale === "ko" ? " · 날짜별 예정 시각" : " · planned time across visible days") : ""}</small>
        </div>}
        </>}
      </main>
      {hasSelection && <aside className="inspector" aria-label={t("selected")}>
        <div className="inspector-head"><div><div className="eyebrow">{selectedLeg ? t("route") : t("selected")}</div><h2>{selectedLeg?.label ?? (selectedActivity ? activityName(selectedActivity, activeTrip.locale) : "")}</h2></div><button type="button" className="icon-button" aria-label={t("close")} onClick={() => { setInspectorOpen(false); if (window.matchMedia("(max-width: 720px)").matches) setSheet("compact") }}><X size={17} /></button></div>
        {selectedLeg ? <LegInspector trip={activeTrip} dayId={selectedDay.id} visitDate={selectedDay.date} leg={selectedLeg} locale={activeTrip.locale} selectedSegmentId={focusedSegmentId} onSelectSegment={(segmentId) => selectJourneySegment(segmentId, selectedDay.id)} routeProviderEndpoint={routeProviderEndpoint} routeLookup={routeLookup?.targetId === selectedLeg.id || selectedLeg.segments.some((segment) => segment.id === routeLookup?.targetId) ? routeLookup : null} onRequestRouteReference={requestSelectedRouteReference} onSaveGtfsRouteReference={saveGtfsLegRouteReference} onSaveMlitRailReference={saveMlitRailReference} onOpenRouteSettings={() => { navigateToSection("more"); setSelectedLegId(null); setSelectedActivityId(null) }} /> : selectedActivity ? <ActivityInspector key={`${selectedActivity.id}:${selectedActivity.fixed}:${selectedActivity.fixedReason ?? ""}:${(selectedActivity.evidenceIds ?? []).join(",")}:${(selectedPlace?.evidence ?? []).map((item) => item.id).join(",")}`} trip={activeTrip} activity={selectedActivity} place={selectedPlace} dayId={selectedDay.id} selectedSegmentId={focusedSegmentId} onSelectSegment={(segmentId) => selectJourneySegment(segmentId, selectedDay.id)} visitDate={selectedDay.date} locale={activeTrip.locale} onSetFixed={handleActivityFixed} onSaveOpeningHours={saveOpeningHours} onSaveOperatorSchedule={saveOperatorSchedule} onSavePlaceCoordinate={savePlaceCoordinate} onBeginCoordinatePick={beginCoordinatePick} onSaveFamilyAccess={saveFamilyAccess} onAddPhoto={addPrivatePhoto} onRemovePhoto={removePrivatePhoto} onDirections={() => window.open(buildDirectionsUrl(selectedActivity, selectedPlace, activeTrip, selectedDay.date), "_blank", "noopener,noreferrer")} routeProviderEndpoint={routeProviderEndpoint} routeLookup={routeLookup?.targetId === selectedActivity.id || selectedActivity.segments?.some((segment) => segment.id === routeLookup?.targetId) ? routeLookup : null} onRequestRouteReference={requestSelectedRouteReference} onSaveGtfsRouteReference={saveGtfsRouteReference} onSaveMlitRailReference={saveMlitRailReference} onOpenRouteSettings={() => { navigateToSection("more"); setSelectedLegId(null); setSelectedActivityId(null) }} /> : null}
        {toast && <div className="toast-message" role="status">{toast}</div>}
      </aside>}

      <nav className="mobile-nav" aria-label="Main navigation">
        <button type="button" className={section === "map" ? "active" : ""} onClick={() => { navigateToSection("map"); setSheet("compact") }}><MapPin size={17} /><span>{t("map")}</span></button>
        <button type="button" className={section === "plan" ? "active" : ""} onClick={() => { navigateToSection("plan"); setSheet("expanded") }}><CalendarDays size={17} /><span>{t("plan")}</span></button>
        <button type="button" className={section === "today" ? "active" : ""} onClick={() => { navigateToSection("today"); setSheet("expanded") } }><Compass size={17} /><span>{t("today")}</span></button>
        <button type="button" className={section === "bookings" ? "active" : ""} onClick={() => { navigateToSection("bookings"); setSheet("expanded") }}><WalletCards size={17} /><span>{t("bookings")}</span></button>
        <button type="button" className={section === "more" ? "active" : ""} onClick={() => { navigateToSection("more"); setSheet("full") }}><MoreHorizontal size={17} /><span>{t("more")}</span></button>
      </nav>
    </div>

    <input ref={importRef} className="visually-hidden" type="file" aria-label={t("import")} accept="application/json,.json,application/zip,.zip,text/markdown,.md,.markdown,.fieldtrip.enc.json,.ftbackup" onChange={(event) => void importBackup(event.currentTarget.files?.[0])} />
    <input ref={sourceFileRef} className="visually-hidden" type="file" aria-label={activeTrip.locale === "ko" ? "원본 자료 추가" : "Add a source file"} accept="application/geo+json,.geojson,application/pdf,.pdf,application/zip,.zip" onChange={(event) => void attachSourceFile(event.currentTarget.files?.[0])} />
    {modal && <ModalShell title={modal === "trip" ? t("newTrip") : modal === "activity" ? t("addActivity") : modal === "replace" ? (activeTrip.locale === "ko" ? "활동 대체" : "Replace activity") : modal === "cost" ? t("addCost") : modal === "booking" ? t("addBooking") : modal === "scenario" ? t("createScenario") : modal === "alternative" ? (activeTrip.locale === "ko" ? "대안 시나리오 만들기" : "Explore alternative") : modal === "markdown" ? (activeTrip.locale === "ko" ? "일정 초안 검토" : "Review itinerary draft") : modal === "encrypted-backup" ? (activeTrip.locale === "ko" ? "암호화 백업 열기" : "Open encrypted backup") : t("confirmSkip")} onClose={() => { setModal(null); setPendingSkip(null); setPendingReplace(null); setPendingAlternative(null); setPendingMarkdownImport(null); setPendingEncryptedBackup(null); setModalError("") }}>
      {modal === "encrypted-backup" && <form className="modal-form" onSubmit={(event) => void handleEncryptedBackupImport(event)} data-testid="encrypted-backup-import-form">
        <p>{activeTrip.locale === "ko" ? `${pendingEncryptedBackup?.name ?? "암호화 백업"} · 암호문은 이 기기에서만 열립니다.` : `${pendingEncryptedBackup?.name ?? "Encrypted backup"} · Decryption happens on this device.`}</p>
        <label>{activeTrip.locale === "ko" ? "백업 암호문" : "Backup passphrase"}<input name="passphrase" type="password" autoComplete="current-password" required minLength={12} autoFocus /></label>
        {modalError && <p className="form-error" role="alert">{modalError}</p>}
        <div className="modal-actions"><Button type="button" variant="outline" onClick={() => { setPendingEncryptedBackup(null); setModal(null); setModalError("") }}>{t("cancel")}</Button><Button type="submit">{activeTrip.locale === "ko" ? "복호화 및 가져오기" : "Decrypt & import"}</Button></div>
      </form>}
      {modal === "trip" && <form className="modal-form" onSubmit={(event) => void handleNewTrip(event)}>
        <label>{t("name")}<input name="name" required maxLength={240} placeholder={activeTrip.locale === "ko" ? "예: 교토 가족 여행" : "e.g. Kyoto family weekend"} /></label>
        <label>{t("start")}<input name="date" type="date" required defaultValue={new Date().toISOString().slice(0, 10)} /></label>
        <label>{t("timezone")}<input name="timezone" required defaultValue="Asia/Tokyo" /></label>
        {modalError && <p className="form-error">{modalError}</p>}<p className="form-note">{t("future")}</p><div className="modal-actions"><Button type="button" variant="outline" onClick={() => setModal(null)}>{t("cancel")}</Button><Button type="submit">{t("addTrip")}</Button></div>
      </form>}
      {modal === "markdown" && pendingMarkdownImport && <form className="modal-form" onSubmit={(event) => void handleMarkdownImport(event)} data-testid="markdown-import-form">
        <p>{pendingMarkdownImport.preview.dayCount} days · {pendingMarkdownImport.preview.activityCount} activities · {pendingMarkdownImport.fileName}</p>
        <label>{t("name")}<input name="name" required maxLength={240} defaultValue={pendingMarkdownImport.preview.suggestedName} /></label>
        <label>{activeTrip.locale === "ko" ? "첫 여행 날짜" : "Trip start date"}<input name="firstDate" type="date" required /></label>
        <label>{t("timezone")}<input name="timezone" required defaultValue={pendingMarkdownImport.preview.suggestedTimezone ?? ""} placeholder="Asia/Tokyo" /></label>
        <p className="form-note">{activeTrip.locale === "ko" ? "이 기기에서만 가져옵니다. 표의 시간은 예정 범위로 유지되며 경로, 장소 좌표, 체류 시간, 운영 시간, 가격, 고정 일정은 만들어지지 않습니다. 원본 Markdown은 백업에 보존됩니다." : "Imported only to this device. Table times remain planned windows; routes, place coordinates, dwell times, hours, prices and fixed-event status are not inferred. The original Markdown is preserved in the backup."}</p>
        {modalError && <p className="form-error" role="alert">{modalError}</p>}
        <div className="modal-actions"><Button type="button" variant="outline" onClick={() => { setModal(null); setPendingMarkdownImport(null); setModalError("") }}>{t("cancel")}</Button><Button type="submit">{activeTrip.locale === "ko" ? "초안 가져오기" : "Import draft"}</Button></div>
      </form>}
      {modal === "activity" && <form className="modal-form" onSubmit={handleAddActivity}>
        <label>{t("title")}<input name="title" required maxLength={500} defaultValue="" autoFocus /></label>
        <details className="place-evidence-fields"><summary>{activeTrip.locale === "ko" ? "장소 위치 근거 (선택)" : "Place location evidence (optional)"}</summary>
          <label>{activeTrip.locale === "ko" ? "주소 또는 위치 메모" : "Address or location note"}<input name="placeAddress" maxLength={1000} /></label>
          <div className="form-grid"><label>{activeTrip.locale === "ko" ? "경도" : "Longitude"}<input name="longitude" type="number" min="-180" max="180" step="any" inputMode="decimal" /></label><label>{activeTrip.locale === "ko" ? "위도" : "Latitude"}<input name="latitude" type="number" min="-90" max="90" step="any" inputMode="decimal" /></label></div>
          <label>{activeTrip.locale === "ko" ? "지도 점 유형" : "Map point type"}<select name="coordinateKind" defaultValue="representative_point"><option value="representative_point">{activeTrip.locale === "ko" ? "대표 지점" : "Representative point"}</option><option value="facility_proxy">{activeTrip.locale === "ko" ? "시설 지점" : "Facility point"}</option><option value="venue_entrance">{activeTrip.locale === "ko" ? "장소 입구" : "Venue entrance"}</option></select></label>
          <label>{activeTrip.locale === "ko" ? "위치 출처 링크 (HTTPS)" : "Location source link (HTTPS)"}<input name="coordinateSource" type="url" inputMode="url" autoComplete="off" placeholder="https://…" /></label>
          <p className="form-note">{activeTrip.locale === "ko" ? "지도 점을 표시하려면 경도·위도와 출처를 입력하세요. 새 점은 미확인으로 표시되며, 대표 지점이나 시설 점은 입구로 간주하지 않습니다." : "To place a map point, enter both coordinates and a source. New points remain unverified; representative and facility points are not treated as entrances."}</p>
        </details>
        <div className="form-grid"><label>Type<select name="kind" defaultValue="place"><option value="place">Place</option><option value="meal">Meal</option><option value="rest">Rest</option><option value="transport">Transport</option><option value="event">Event</option><option value="logistics">Logistics</option></select></label><label>{t("priority")}<select name="priority" defaultValue="optional"><option value="core">{t("core")}</option><option value="strong">{t("strong")}</option><option value="optional">{t("optional")}</option><option value="recovery">{t("recovery")}</option></select></label></div>
        <div className="form-grid"><label>{t("start")}<input name="targetStart" type="time" /></label><label>{t("end")}<input name="targetEnd" type="time" /></label></div>
        <label>{t("dwell")} · {activeTrip.locale === "ko" ? "분 (선택)" : "minutes (optional)"}<input name="duration" type="number" min="0" max="1440" /></label><label className="check-field"><input name="fixed" type="checkbox" />{t("fixed")}</label><label>{t("note")}<textarea name="reason" rows={2} maxLength={5000} /></label>
        <p className="form-note">{activeTrip.locale === "ko" ? "이동 경로, 운영 시간 및 접근 정보는 별도 근거가 없으면 미확인입니다." : "Route, opening hours and family access stay unknown until separately sourced."}</p>{modalError && <p className="form-error" role="alert">{modalError}</p>}<div className="modal-actions"><Button type="button" variant="outline" onClick={() => setModal(null)}>{t("cancel")}</Button><Button type="submit">{t("save")}</Button></div>
      </form>}
      {modal === "replace" && <form className="modal-form" onSubmit={handleReplaceActivity}>
        <label>{activeTrip.locale === "ko" ? "저장된 장소 후보 (선택)" : "Saved place candidate (optional)"}<select name="placeId" defaultValue="" onChange={(event) => {
          const selectedPlace = activeTrip.places.find((place) => place.id === event.currentTarget.value)
          const titleInput = event.currentTarget.form?.elements.namedItem("title")
          if (selectedPlace && titleInput instanceof HTMLInputElement && !titleInput.value.trim()) titleInput.value = selectedPlace.name
        }}><option value="">{activeTrip.locale === "ko" ? "장소 없이 유지" : "No saved place"}</option>{activeTrip.places.map((place) => <option key={place.id} value={place.id}>{place.name}{place.coordinate ? " · map point" : " · location unknown"}</option>)}</select></label>
        <label>{t("title")}<input name="title" required maxLength={500} autoFocus /></label><label>Type<select name="kind" defaultValue="place"><option value="place">Place</option><option value="meal">Meal</option><option value="rest">Rest</option><option value="event">Event</option><option value="other">Other</option></select></label><label>{t("note")}<textarea name="reason" rows={2} maxLength={5000} /></label><p className="form-note">{activeTrip.locale === "ko" ? "저장된 장소를 선택하면 기존 좌표 및 근거를 연결합니다. 새 이동 경로, 시간 및 운영 정보는 미확인으로 유지됩니다." : "A saved place keeps its existing coordinate evidence. New connections, timing, and operating details remain unknown until sourced."}</p><div className="modal-actions"><Button type="button" variant="outline" onClick={() => { setPendingReplace(null); setModal(null) }}>{t("cancel")}</Button><Button type="submit">{activeTrip.locale === "ko" ? "활동 대체" : "Replace activity"}</Button></div>
      </form>}
      {modal === "cost" && <form className="modal-form" onSubmit={handleAddCost}>
        <label>{t("title")}<input name="title" required maxLength={500} /></label><div className="form-grid"><label>{t("amount")}<input name="amount" type="number" min="0" step="0.01" /></label><label>{t("currency")}<input name="currency" defaultValue="USD" maxLength={3} /></label></div>
        <div className="form-grid"><label>Quantity<input name="quantity" type="number" min="0.01" step="0.01" defaultValue="1" /></label><label>Category<select name="category"><option value="other">Other</option><option value="transport">Transport</option><option value="ticket">Ticket</option><option value="stay">Stay</option><option value="food">Food</option></select></label></div>
        <label>{t("status")}<select name="status"><option value="planned">Planned</option><option value="booked">Booked</option><option value="paid">Paid</option><option value="unknown">Unknown</option></select></label><label>{t("note")}<textarea name="note" rows={2} /></label><div className="modal-actions"><Button type="button" variant="outline" onClick={() => setModal(null)}>{t("cancel")}</Button><Button type="submit">{t("save")}</Button></div>
      </form>}
      {modal === "booking" && <form className="modal-form" onSubmit={handleAddBooking}>
        <label>{t("title")}<input name="title" required maxLength={500} /></label><div className="form-grid"><label>Type<select name="kind"><option value="transport">Transport</option><option value="flight">Flight</option><option value="stay">Stay</option><option value="ticket">Ticket</option><option value="meal">Meal</option><option value="other">Other</option></select></label><label>{t("status")}<select name="status"><option value="planned">Planned</option><option value="reserved">Reserved</option><option value="confirmed">Confirmed</option><option value="unknown">Unknown</option></select></label></div>
        <label>{t("provider")}<input name="provider" maxLength={240} /></label><label>{t("bookingCode")}<input name="code" maxLength={1000} autoComplete="off" /></label><label>{t("note")}<textarea name="note" rows={2} maxLength={10000} /></label><p className="form-note">{t("private")}. Backup exports include these booking details.</p><div className="modal-actions"><Button type="button" variant="outline" onClick={() => setModal(null)}>{t("cancel")}</Button><Button type="submit">{t("save")}</Button></div>
      </form>}
      {modal === "scenario" && <form className="modal-form" onSubmit={(event) => { event.preventDefault(); const form = new FormData(event.currentTarget); startScenario(String(form.get("name") || "What if…")) }}>
        <label>{t("scenarioName")}<input name="name" maxLength={240} defaultValue="What if we skip one stop?" autoFocus /></label><p className="form-note">{activeTrip.locale === "ko" ? "기준 일정은 그대로 보존하고 별도 시나리오에서 변경을 검토합니다." : "The baseline stays immutable. Changes apply only to this separate scenario."}</p>{modalError && <p className="form-error">{modalError}</p>}<div className="modal-actions"><Button type="button" variant="outline" onClick={() => setModal(null)}>{t("cancel")}</Button><Button type="submit">{t("createScenario")}</Button></div>
      </form>}
      {modal === "alternative" && (() => {
        const alternative = activeTrip.conditionalPlans?.find((item) => item.id === pendingAlternative)
        if (!alternative) return <div className="modal-form"><p>{activeTrip.locale === "ko" ? "이 대안을 찾을 수 없습니다." : "This alternative is no longer available."}</p><Button type="button" variant="outline" onClick={() => setModal(null)}>{t("close")}</Button></div>
        return <form className="modal-form alternative-form" onSubmit={startAlternativeScenario}>
          <div className="alternative-summary"><strong>{alternative.trigger}</strong><p>{alternative.action}</p>{alternative.preserve.length > 0 && <small>{activeTrip.locale === "ko" ? "유지할 항목" : "Keep in plan"}: {alternative.preserve.join(" · ")}</small>}</div>
          <p className="form-note">{activeTrip.locale === "ko" ? "별도 시나리오에서 제외할 선택 항목을 고르세요. 고정 일정과 핵심 활동은 여기서 제외할 수 없습니다. 선택하지 않은 일정은 그대로 유지됩니다." : "Choose optional stops to leave out in this branch. Fixed events and core activities stay protected here. Unchecked activities stay in the plan."}</p>
          <div className="alternative-days">{scenario.days.map((dayPlan, dayIndex) => {
            const candidates = dayPlan.activities.filter((activity) => activity.status === "planned")
            if (!candidates.length) return null
            return <fieldset className="alternative-day" key={dayPlan.id}><legend>{dayPlan.label || `Day ${dayIndex + 1}`} · {shortDate(dayPlan.date, activeTrip.locale)}</legend>
              {candidates.map((activity) => {
                const protectedItem = activity.fixed || activity.priority === "core" || activity.priorityEvidenceStatus === "unknown"
                return <label className={["alternative-stop", protectedItem && "protected"].filter(Boolean).join(" ")} key={activity.id}>
                  <input type="checkbox" name="skipActivity" value={activity.id} disabled={protectedItem} />
                  <span>{activityName(activity, activeTrip.locale)}</span>
                  <small>{activity.fixed ? t("fixed") : activity.priority === "core" ? t("core") : activity.priorityEvidenceStatus === "unknown" ? (activeTrip.locale === "ko" ? "우선순위 미확인" : "Priority unknown") : activity.priority}</small>
                </label>
              })}
            </fieldset>
          })}</div>
          {modalError && <p className="form-error" role="alert">{modalError}</p>}
          <div className="modal-actions"><Button type="button" variant="outline" onClick={() => { setModal(null); setPendingAlternative(null) }}>{t("cancel")}</Button><Button type="submit">{activeTrip.locale === "ko" ? "대안 분기 만들기" : "Create alternative branch"}</Button></div>
        </form>
      })()}
      {modal === "skip" && <div className="modal-form"><p className="core-warning"><Flag size={16} /> {t("deleteProtectedWarn")}</p><div className="modal-actions"><Button variant="outline" onClick={() => { setPendingSkip(null); setModal(null) }}>{t("cancel")}</Button><Button variant="destructive" onClick={confirmProtectedSkip}>{t("confirmSkip")}</Button></div></div>}
    </ModalShell>}
  </div>
}

function routePaletteColor(index: number) {
  return ["#51708b", "#9c624f", "#707a55", "#826d99", "#a08045", "#4b8584", "#a45d76", "#6e77a5", "#86704a", "#4d7780", "#9a6557"][index % 11]
}

function TodayPanel({ day, activity, directionsHref, locale, onSelect, onDone, onDelay, onSkip }: { day: DayPlan; activity: Activity | null; directionsHref: string | null; locale: Locale; onSelect: (activity: Activity) => void; onDone: (activity: Activity) => void; onDelay: (activity: Activity) => void; onSkip: (activity: Activity) => void }) {
  const t = (key: LabelKey) => label(locale, key)
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const pane = document.querySelector<HTMLElement>("#plan-pane")
      if (pane) pane.scrollTop = 0
    })
    return () => window.cancelAnimationFrame(frame)
  }, [activity?.id])
  const name = activity ? activityName(activity, locale) : locale === "ko" ? "남은 활동이 없습니다." : "No planned activity remains."
  const travelCheck = activity ? nextTravelCheck(day, activity) : null
  const departureIssue = calculateDay(day).issues.find((issue) => issue.code.startsWith("last_departure_")) ?? null
  const boardingPlan = activity ? boardingCutoffPlan(activity) : null
  const travelCheckMessage = travelCheck === "geometry_unknown"
    ? locale === "ko" ? "운영사에 역·승강장·하차 지점을 확인하세요. 경로 형태는 미확인입니다." : "Route geometry is unverified. Confirm the station, platform and exit with the operator."
    : travelCheck === "geometry_reference"
      ? locale === "ko" ? "계산된 경로 선은 참고용입니다. 실제 역·승강장·하차 지점과 현재 운행을 운영사에 확인하세요." : "This routed line is a reference. Confirm the actual station, platform, exit and current service with the operator."
    : travelCheck === "connection_unknown"
      ? locale === "ko" ? "연결 경로가 미확인입니다. 출발 전에 다음 장소까지 이동 방법을 확인하세요." : "The connection is unknown. Confirm how to reach the next stop before leaving."
      : null
  return <div className="special-panel today-panel">
    <div className="eyebrow">{t("today").toUpperCase()} · {shortDate(day.date, locale)}</div><h2>{locale === "ko" ? "지금부터 다음 일정까지" : "From here to what’s next"}</h2>
    <p className="muted-copy">{t("plannedOnly")}</p>
    <section className="next-action-card"><div className="eyebrow">{locale === "ko" ? "다음 활동" : "NEXT UP"}</div><h3>{name}</h3>{activity && <><p>{itineraryTime(activity, locale)}</p><p>{durationSummary(activity, locale)}</p>{travelCheck && <div className="today-route-check" role="status"><CircleHelp size={15} /><span><strong>{locale === "ko" ? "출발 전 경로 확인" : "Check before departure"}</strong>{travelCheckMessage}</span></div>}{directionsHref && <div className="today-navigation"><Button asChild variant="outline" className="today-directions-button"><a href={directionsHref} target="_blank" rel="noopener noreferrer"><Compass aria-hidden="true" />{t("navigation")}<ArrowUpRight aria-hidden="true" /></a></Button></div>}<div className="today-actions"><Button onClick={() => onDone(activity)}><Check size={15} /> {t("done")}</Button><Button variant="outline" onClick={() => onDelay(activity)}>+15 min</Button><Button variant="outline" onClick={() => onSkip(activity)}>{t("skip")}</Button></div><button className="text-button" onClick={() => onSelect(activity)}>{locale === "ko" ? "상세 정보" : "Open details"} ↗</button></>}</section>
    <section className="today-safety"><h3>{t("latestSafe")}</h3><p>{day.lastDeparture?.at ? `${day.lastDeparture.at} · ${day.lastDeparture.label}` : t("notSet")}</p><span className="evidence-pill">{day.lastDeparture?.source === "verified" ? t("verified") : t("unknown")}</span>{departureIssue && <div className="today-route-check" role="status"><CircleHelp size={15} /><span><strong>{locale === "ko" ? "귀가 출발 확인" : "Confirm return cutoff"}</strong>{scheduleIssueMessage(departureIssue, day, locale)} {locale === "ko" ? "운영사에서 현재 귀가편을 확인한 뒤 이 시각에 의존하세요." : "Confirm the current return service with the operator before relying on this time."}</span></div>}</section>
    {boardingPlan && activity?.transport && <section className="today-safety today-cutoff"><h3>{locale === "ko" ? "승차 마감 참고" : "Boarding cutoff reference"}</h3><p>{boardingPlan.boardBy
      ? locale === "ko"
        ? `${activity.transport.boardAt ?? "승차 위치 미확인"}에 ${boardingPlan.boardBy}${boardingPlan.dayOffset === -1 ? " 전날" : ""}까지 도착하세요. ${boardingPlan.departureTarget} 예정 시간 기준입니다.`
        : `Be at ${activity.transport.boardAt ?? "the unknown boarding point"} by ${boardingPlan.boardBy}${boardingPlan.dayOffset === -1 ? " the previous day" : ""}, based on the ${boardingPlan.departureTarget} planned target.`
      : locale === "ko"
        ? `출발 전 ${boardingPlan.cutoffMinutes}분이 필요하다는 참고입니다. 정확한 출발 목표 시각은 미확인입니다.`
        : `Allow ${boardingPlan.cutoffMinutes} min before departure. The exact departure target is unknown.`}</p><span className={`evidence-pill ${activity.transport.serviceStatus ?? "unknown"}`}>{activity.transport.serviceStatus ?? t("unknown")}</span><small>{locale === "ko" ? "가져온 운행 참고 · 실시간 아님. 운영사에 현재 출발 시각을 확인하세요." : "Imported service reference · not live. Confirm the current departure with the operator."}</small>{activity.transport.sourceUrl && <a href={activity.transport.sourceUrl} target="_blank" rel="noopener noreferrer">{activity.transport.sourceName ?? "Source"} ↗</a>}</section>}
    <section className="today-safety"><h3>{t("transport")}</h3><p>{locale === "ko" ? "실시간 운행·지연 정보는 연결되지 않았습니다." : "Live transit conditions are not connected. Verify the next service with the operator."}</p></section>
    <p className="private-note">{t("private")}</p>
  </div>
}

function majorToMinor(amount: number, currency: string) {
  if (!Number.isFinite(amount) || amount < 0) return null
  try {
    const digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2
    const minor = Math.round(amount * 10 ** digits)
    return Number.isSafeInteger(minor) && minor <= 1_000_000_000 ? minor : null
  } catch { return null }
}

function BookingsPanel({ trip, locale, onAddBooking, onAddCost, totals, unknownCount }: { trip: Trip; locale: Locale; onAddBooking: () => void; onAddCost: () => void; totals: { currency: string; amount: number }[]; unknownCount: number }) {
  const t = (key: LabelKey) => label(locale, key)
  const money = (amount: number, currency: string) => {
    const digits = new Intl.NumberFormat(locale === "ko" ? "ko-KR" : "en-US", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2
    return new Intl.NumberFormat(locale === "ko" ? "ko-KR" : "en-US", { style: "currency", currency, maximumFractionDigits: digits }).format(amount / 10 ** digits)
  }
  return <div className="special-panel booking-panel"><div className="eyebrow">{t("private").toUpperCase()}</div><h2>{locale === "ko" ? "예약과 여행 비용" : "Bookings & trip costs"}</h2>
    <div className="cost-total"><span>{t("total")}</span><strong>{totals.length ? totals.map(({ amount, currency }) => <span key={currency}>{money(amount, currency)}</span>) : t("unknown")}</strong><small>{t("unknownCosts")} {unknownCount > 0 && `(${unknownCount})`}</small></div>
    <div className="section-head"><h3>{t("bookings")}</h3><Button size="sm" variant="outline" onClick={onAddBooking}><Plus size={14} /> {t("addBooking")}</Button></div>
    {!trip.bookings.length ? <div className="booking-empty">{t("noBookings")}</div> : <div className="booking-list">{trip.bookings.map((booking) => <article key={booking.id} className="booking-item"><div className="booking-icon"><WalletCards size={15} /></div><details className="booking-details">
      <summary className="booking-summary"><span><strong>{booking.title}</strong><small>{booking.kind} · {booking.status}{booking.provider ? ` · ${booking.provider}` : ""}</small></span><ChevronDown size={14} aria-hidden="true" /></summary>
      <div className="booking-detail-content">
        {(booking.startsAt || booking.endsAt) && <p>{booking.startsAt ?? t("unknown")} – {booking.endsAt ?? t("unknown")}</p>}
        {booking.sourceUrl && <a href={booking.sourceUrl} target="_blank" rel="noopener noreferrer">{locale === "ko" ? "예약 출처 열기 ↗" : "Open booking source ↗"}</a>}
        {booking.alternativeUrl && <a href={booking.alternativeUrl} target="_blank" rel="noopener noreferrer">{locale === "ko" ? "대체 출처 열기 ↗" : "Open alternative source ↗"}</a>}
        {booking.confirmationCode && <small className="private-code">{t("bookingCode")}: {booking.confirmationCode}</small>}
        {booking.privateNotes && <p className="booking-notes">{booking.privateNotes}</p>}
      </div>
    </details></article>)}</div>}
    <div className="section-head cost-head"><h3>{t("cost")}</h3><Button size="sm" variant="outline" onClick={onAddCost}><Plus size={14} /> {t("addCost")}</Button></div>
    {!trip.costs.length ? <div className="booking-empty">{t("noCosts")}</div> : <div className="cost-list">{trip.costs.map((line) => <article key={line.id}><span>{line.label}<small>{line.category} · {line.status} · ×{line.quantity}</small></span><strong>{line.amountMinor === null ? t("unknown") : money(line.amountMinor * line.quantity, line.currency)}</strong></article>)}</div>}
    <p className="form-note">{locale === "ko" ? "출처 가격은 미확인 견적으로 표시되며 확인된 합계에서 제외됩니다. 예약은 제공자가 확인하지 않습니다." : "Source prices remain unconfirmed quotes and are excluded from known totals. Booking states are not provider-confirmed."}</p>
  </div>
}

function ActivityInspector({ trip, activity, place, dayId, visitDate, locale, selectedSegmentId, onSelectSegment, onSetFixed, onSaveOpeningHours, onSaveOperatorSchedule, onSavePlaceCoordinate, onBeginCoordinatePick, onSaveFamilyAccess, onAddPhoto, onRemovePhoto, onDirections, routeProviderEndpoint, routeLookup, onRequestRouteReference, onSaveGtfsRouteReference, onSaveMlitRailReference, onOpenRouteSettings }: { trip: Trip; activity: Activity; place: Trip["places"][number] | undefined; dayId: string; visitDate: string; locale: Locale; selectedSegmentId: string | null; onSelectSegment: (segmentId: string) => void; onSetFixed: (activityId: string, fixed: boolean, reason: string) => boolean; onSaveOpeningHours: (activityId: string, values: OpeningHoursInput) => boolean; onSaveOperatorSchedule: (dayId: string, activityId: string, values: OperatorScheduleInput) => boolean; onSavePlaceCoordinate: (placeId: string, values: PlaceCoordinateInput) => boolean; onBeginCoordinatePick: (placeId: string) => void; onSaveFamilyAccess: (placeId: string, field: FamilyAccessField, values: FamilyAccessInput) => boolean; onAddPhoto: (placeId: string, photo: TripPhoto) => boolean; onRemovePhoto: (placeId: string, photoId: string) => boolean; onDirections: () => void; routeProviderEndpoint: string; routeLookup: RouteLookupState; onRequestRouteReference: (target: RouteReferenceTarget, model: ValhallaTravelModel) => void; onSaveGtfsRouteReference: (dayId: string, activityId: string, candidate: GtfsRouteCandidate, source: GtfsRouteSource) => boolean; onSaveMlitRailReference: (dayId: string, target: RouteReferenceTarget, candidate: MlitRailRouteCandidate) => boolean; onOpenRouteSettings: () => void }) {
  const t = (key: LabelKey) => label(locale, key)
  const isTransportActivity = activity.kind === "transport" || Boolean(activity.transport) || Boolean(activity.segments?.some((segment) => segment.kind !== "wait" && segment.kind !== "buffer"))
  const unknownFields = ["stroller", "carrier", "elevator", "restroom", "feeding", "warming", "carSeat", "seatBelt"] as const
  const fieldLabel: Record<(typeof unknownFields)[number], LabelKey> = { stroller: "stroller", carrier: "carrier", elevator: "elevator", restroom: "restroom", feeding: "feeding", warming: "warming", carSeat: "carSeat", seatBelt: "seatBelt" }
  const modeNames: Record<TransportMode, string> = locale === "ko"
    ? { walk: "도보", rail: "철도", metro: "지하철", bus: "버스", shuttle: "셔틀", ropeway: "로프웨이", ferry: "페리", flight: "항공", bike: "자전거", drive: "자동차", taxi: "택시", transfer: "환승", unknown: "미확인" }
    : { walk: "Walk", rail: "Rail", metro: "Metro", bus: "Bus", shuttle: "Shuttle", ropeway: "Ropeway", ferry: "Ferry", flight: "Flight", bike: "Bike", drive: "Drive", taxi: "Taxi", transfer: "Transfer", unknown: "Unknown" }
  const segmentKinds: Record<SegmentKind, string> = locale === "ko"
    ? { ride: "승차", walk: "도보", wait: "대기", transfer: "환승", buffer: "여유", unknown: "미확인" }
    : { ride: "Ride", walk: "Walk", wait: "Wait", transfer: "Transfer", buffer: "Buffer", unknown: "Unknown" }
  const origin = activity.transport ? trip.places.find((item) => item.id === activity.transport?.fromPlaceId) : undefined
  const transportDestination = activity.transport ? trip.places.find((item) => item.id === activity.transport?.toPlaceId) : undefined
  const activityEvidence = (activity.evidenceIds ?? []).map((id) => trip.evidence.find((item) => item.id === id)).filter((item): item is Evidence => item !== undefined)
  const openingEvidence = activityEvidence.find((item) => item.field === "opening_hours")
  const openingStatus = activity.openingWindow?.validUntil && visitDate > activity.openingWindow.validUntil ? "stale" : openingEvidence?.status ?? activity.openingWindow?.status ?? "unknown"
  const operatorScheduleEvidence = activityEvidence.filter((item) => item.field.startsWith("transport.schedule.") || item.field === "transport_schedule")
  const operatorStatuses = operatorScheduleEvidence.filter((item) => item.status !== "unknown").map((item) => item.status)
  const operatorScheduleNeedsRecheck = operatorScheduleEvidence.some((item) => item.validUntil && visitDate > item.validUntil.slice(0, 10))
  const operatorScheduleStatus: EvidenceStatus = operatorScheduleNeedsRecheck
    ? "stale"
    : operatorStatuses.length && operatorStatuses.every((value) => value === operatorStatuses[0]) ? operatorStatuses[0] : operatorStatuses.length ? "unverified" : "unknown"
  const fieldEvidence = Array.from(new Map([...activityEvidence, ...(place?.evidence ?? [])].map((item) => [item.id, item])).values())
  const privatePhotos = (trip.photos ?? []).filter((photo) => place?.photoIds.includes(photo.id))
  const [weatherState, setWeatherState] = useState<{ key: string; requestId: number; lookup: WeatherLookup | null; loading: boolean; error: string } | null>(null)
  const weatherRequestSequence = useRef(0)
  const weatherKey = `${activity.id}\u001f${visitDate}\u001f${trip.timezone}\u001f${place?.coordinate?.join(",") ?? ""}`
  const currentWeatherState = weatherState?.key === weatherKey ? weatherState : null
  const weatherLookup = currentWeatherState?.lookup ?? null
  const weatherLoading = currentWeatherState?.loading ?? false
  const weatherError = currentWeatherState?.error ?? ""
  const weatherUnavailable = weatherUnavailableReason(visitDate, trip.timezone, place?.coordinate)
  const coordinateEvidence = place?.evidence.find((item) => item.field === "coordinate")
  const coordinateStatus: EvidenceStatus = coordinateEvidence?.validUntil && visitDate > coordinateEvidence.validUntil.slice(0, 10) ? "stale" : coordinateEvidence?.status ?? (place?.coordinate ? "unverified" : "unknown")
  const coordinateInputFor = (): PlaceCoordinateInput => ({
    longitude: place?.coordinate ? String(place.coordinate[0]) : "",
    latitude: place?.coordinate ? String(place.coordinate[1]) : "",
    kind: place?.coordinateKind ?? (place?.coordinate ? "representative_point" : ""),
    status: coordinateEvidence?.status ?? (place?.coordinate ? "unverified" : "unknown"),
    sourceUrl: coordinateEvidence?.sourceUrl ?? "",
    checkedOn: coordinateEvidence?.observedAt?.slice(0, 10) ?? "",
    validUntil: coordinateEvidence?.validUntil?.slice(0, 10) ?? "",
  })
  const evidenceFieldLabel = (field: string) => {
    if (field === "opening_hours") return locale === "ko" ? "운영 시간" : "Opening hours"
    if (field === "coordinate") return locale === "ko" ? "지도 좌표" : "Map coordinate"
    if (field.startsWith("transport.schedule.")) {
      const scheduleLabels: Record<string, string> = {
        departure: locale === "ko" ? "출발 시각" : "Scheduled departure",
        arrival: locale === "ko" ? "도착 시각" : "Scheduled arrival",
        durationMinutes: locale === "ko" ? "이동 시간" : "Scheduled duration",
        boardAt: locale === "ko" ? "승차 위치" : "Boarding point",
        exitAt: locale === "ko" ? "하차 정류장" : "Exit stop",
        fareNote: locale === "ko" ? "요금 참고" : "Fare note",
        operatorPolicy: locale === "ko" ? "운영사 규칙" : "Operator rule",
      }
      return scheduleLabels[field.slice("transport.schedule.".length)] ?? field
    }
    if (field.startsWith("familyAccess.")) {
      const accessField = field.slice("familyAccess.".length) as FamilyAccessField
      if (unknownFields.includes(accessField)) return t(fieldLabel[accessField])
    }
    return field
  }
  const accessInputFor = (field: FamilyAccessField): FamilyAccessInput => {
    const evidence = place?.evidence.find((item) => item.field === `familyAccess.${field}`)
    const value = place?.familyAccess[field] ?? ""
    return { value, status: evidence?.status ?? (value ? "unverified" : "unknown"), sourceUrl: evidence?.sourceUrl ?? "", checkedOn: evidence?.observedAt?.slice(0, 10) ?? "", validUntil: evidence?.validUntil?.slice(0, 10) ?? "" }
  }
  const [openingValues, setOpeningValues] = useState<OpeningHoursInput>({
    opens: activity.openingWindow?.opens ?? "", closes: activity.openingWindow?.closes ?? "",
    status: activity.openingWindow?.status ?? "unknown", sourceUrl: openingEvidence?.sourceUrl ?? "",
    checkedOn: openingEvidence?.observedAt?.slice(0, 10) ?? "", validUntil: openingEvidence?.validUntil?.slice(0, 10) ?? "",
  })
  const [openingError, setOpeningError] = useState("")
  const [operatorScheduleValues, setOperatorScheduleValues] = useState<OperatorScheduleInput>(() => operatorScheduleInputFor(activity.transport?.operatorSchedule, activityEvidence))
  const [operatorScheduleError, setOperatorScheduleError] = useState("")
  const [operatorScheduleEditorOpen, setOperatorScheduleEditorOpen] = useState(!activity.transport?.operatorSchedule)
  const [fixedChecked, setFixedChecked] = useState(activity.fixed)
  const [fixedReason, setFixedReason] = useState(activity.fixedReason ?? "")
  const [fixedError, setFixedError] = useState("")
  const [accessField, setAccessField] = useState<FamilyAccessField>("stroller")
  const [accessValues, setAccessValues] = useState<FamilyAccessInput>(() => accessInputFor("stroller"))
  const [accessError, setAccessError] = useState("")
  const [coordinateValues, setCoordinateValues] = useState<PlaceCoordinateInput>(() => coordinateInputFor())
  const [coordinateError, setCoordinateError] = useState("")
  const [photoError, setPhotoError] = useState("")
  const [photoBusy, setPhotoBusy] = useState(false)
  function updateAccessValue<K extends keyof FamilyAccessInput>(field: K, value: FamilyAccessInput[K]) {
    setAccessValues((current) => ({ ...current, [field]: value }))
    setAccessError("")
  }
  function updateCoordinateValue<K extends keyof PlaceCoordinateInput>(field: K, value: PlaceCoordinateInput[K]) {
    setCoordinateValues((current) => ({ ...current, [field]: value }))
    setCoordinateError("")
  }
  function updateOpeningValue<K extends keyof OpeningHoursInput>(field: K, value: OpeningHoursInput[K]) {
    setOpeningValues((current) => ({ ...current, [field]: value }))
    setOpeningError("")
  }
  function updateOperatorScheduleValue<K extends keyof OperatorScheduleInput>(field: K, value: OperatorScheduleInput[K]) {
    setOperatorScheduleValues((current) => ({ ...current, [field]: value }))
    setOperatorScheduleError("")
  }
  const handleOpeningHoursSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const sourceUrl = openingValues.sourceUrl.trim()
    if (sourceUrl) {
      try { if (new URL(sourceUrl).protocol !== "https:") throw new Error() }
      catch { setOpeningError(locale === "ko" ? "출처는 HTTPS 링크여야 합니다." : "Source must be an HTTPS link."); return }
    }
    if (openingValues.status === "verified" && (!openingValues.opens || !openingValues.closes || !sourceUrl || !openingValues.checkedOn)) {
      setOpeningError(locale === "ko" ? "확인된 시간에는 시작·종료 시각, HTTPS 출처, 확인 날짜가 필요합니다." : "Verified hours need opening and closing times, an HTTPS source and a checked date.")
      return
    }
    if (openingValues.checkedOn && openingValues.validUntil && openingValues.validUntil < openingValues.checkedOn) {
      setOpeningError(locale === "ko" ? "유효 종료일은 확인 날짜보다 빠를 수 없습니다." : "Expiry date cannot be earlier than the checked date.")
      return
    }
    if (!onSaveOpeningHours(activity.id, openingValues)) {
      setOpeningError(locale === "ko" ? "시간과 출처를 저장할 수 없습니다." : "Opening hours could not be saved.")
      return
    }
    setOpeningError("")
  }
  const handleOperatorScheduleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const result = buildOperatorSchedule(operatorScheduleValues)
    if (!result.ok) {
      setOperatorScheduleError(result.error)
      return
    }
    if (!onSaveOperatorSchedule(dayId, activity.id, operatorScheduleValues)) {
      setOperatorScheduleError(locale === "ko" ? "시간표 참고를 저장할 수 없습니다." : "The timetable reference could not be saved.")
      return
    }
    setOperatorScheduleError("")
  }
  const handleFixedSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!onSetFixed(activity.id, fixedChecked, fixedReason)) {
      setFixedError(locale === "ko" ? "고정 일정에는 이유가 필요합니다." : "Add a reason before marking this event fixed.")
      return
    }
    setFixedError("")
  }
  const handleFamilyAccessSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const sourceUrl = accessValues.sourceUrl.trim()
    if (sourceUrl) {
      try { if (new URL(sourceUrl).protocol !== "https:") throw new Error() }
      catch { setAccessError(locale === "ko" ? "출처는 HTTPS 링크여야 합니다." : "Source must be an HTTPS link."); return }
    }
    if (accessValues.status === "verified" && (!accessValues.value.trim() || !sourceUrl || !accessValues.checkedOn)) {
      setAccessError(locale === "ko" ? "확인된 접근 정보에는 내용, HTTPS 출처, 확인 날짜가 필요합니다." : "Verified access facts need a value, an HTTPS source and a checked date.")
      return
    }
    if (accessValues.checkedOn && accessValues.validUntil && accessValues.validUntil < accessValues.checkedOn) {
      setAccessError(locale === "ko" ? "유효 종료일은 확인 날짜보다 빠를 수 없습니다." : "Expiry date cannot be earlier than the checked date.")
      return
    }
    if (!place || !onSaveFamilyAccess(place.id, accessField, accessValues)) {
      setAccessError(locale === "ko" ? "접근 정보와 출처를 저장할 수 없습니다." : "Family access fact could not be saved.")
      return
    }
    setAccessError("")
  }
  const handlePlaceCoordinateSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const hasLongitude = Boolean(coordinateValues.longitude.trim())
    const hasLatitude = Boolean(coordinateValues.latitude.trim())
    if (hasLongitude !== hasLatitude) {
      setCoordinateError(locale === "ko" ? "경도와 위도를 모두 입력하거나 모두 비워 두세요." : "Enter both longitude and latitude, or leave both blank.")
      return
    }
    if (hasLongitude && !coordinateValues.kind) {
      setCoordinateError(locale === "ko" ? "지도 점 유형을 선택하세요." : "Choose a map point type.")
      return
    }
    const sourceUrl = coordinateValues.sourceUrl.trim()
    if (sourceUrl) {
      try {
        const source = new URL(sourceUrl)
        if (source.protocol !== "https:" || source.username || source.password) throw new Error()
      } catch {
        setCoordinateError(locale === "ko" ? "출처는 자격 정보가 없는 HTTPS 링크여야 합니다." : "Use an HTTPS source without embedded credentials.")
        return
      }
    }
    if (coordinateValues.status === "verified" && (!hasLongitude || !coordinateValues.kind || !sourceUrl || !coordinateValues.checkedOn)) {
      setCoordinateError(locale === "ko" ? "확인된 좌표에는 점 유형, 출처, 확인 날짜가 필요합니다." : "Verified coordinates need a point type, HTTPS source and checked date.")
      return
    }
    const changed = hasLongitude && hasLatitude && (Number(coordinateValues.longitude) !== place?.coordinate?.[0] || Number(coordinateValues.latitude) !== place?.coordinate?.[1])
    if (changed && !sourceUrl) {
      setCoordinateError(locale === "ko" ? "새 좌표를 저장하려면 출처 HTTPS 링크가 필요합니다." : "Add an HTTPS source before saving a new coordinate.")
      return
    }
    if (coordinateValues.checkedOn && coordinateValues.validUntil && coordinateValues.validUntil < coordinateValues.checkedOn) {
      setCoordinateError(locale === "ko" ? "유효 종료일은 확인 날짜보다 빠를 수 없습니다." : "Expiry date cannot be earlier than the checked date.")
      return
    }
    if (!place || !onSavePlaceCoordinate(place.id, coordinateValues)) {
      setCoordinateError(locale === "ko" ? "좌표와 근거를 저장할 수 없습니다." : "Coordinate and evidence could not be saved.")
      return
    }
    setCoordinateError("")
  }
  const handlePhotoSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const formElement = event.currentTarget
    const form = new FormData(formElement)
    const file = form.get("photo")
    if (!place || !(file instanceof File) || !file.size) {
      setPhotoError(locale === "ko" ? "사진 파일을 선택하세요." : "Choose a photo file.")
      return
    }
    if (form.get("rightsConfirmed") !== "on") {
      setPhotoError(locale === "ko" ? "사진 사용 권한을 확인하세요." : "Confirm that you own or have permission to use this photo.")
      return
    }
    const rights = String(form.get("rights"))
    if (rights !== "creator" && rights !== "permission") {
      setPhotoError(locale === "ko" ? "사진 사용 권한을 선택하세요." : "Select the photo rights basis.")
      return
    }
    setPhotoBusy(true)
    setPhotoError("")
    try {
      const photo = await preparePrivatePhoto(file, String(form.get("caption") ?? ""), rights)
      if (!onAddPhoto(place.id, photo)) {
        setPhotoError(locale === "ko" ? "사진 한도에 도달했거나 저장 공간이 부족합니다." : "Photo limit reached or local storage is full.")
        return
      }
      formElement.reset()
    } catch (error) {
      setPhotoError(error instanceof Error ? error.message : locale === "ko" ? "사진을 준비하지 못했습니다." : "Photo could not be prepared.")
    } finally {
      setPhotoBusy(false)
    }
  }
  const requestWeatherForecast = async () => {
    const requestId = ++weatherRequestSequence.current
    setWeatherState({ key: weatherKey, requestId, lookup: null, loading: true, error: "" })
    try {
      const result = await fetchOpenMeteoForecastDay(visitDate, trip.timezone, place?.coordinate)
      if (requestId === weatherRequestSequence.current) setWeatherState({ key: weatherKey, requestId, lookup: result, loading: false, error: "" })
    } catch {
      if (requestId === weatherRequestSequence.current) setWeatherState({ key: weatherKey, requestId, lookup: null, loading: false, error: locale === "ko" ? "예보를 가져오지 못했습니다. 날씨는 미확인으로 둡니다." : "Forecast could not be loaded. Weather remains unknown." })
    }
  }
  return <div className="inspector-body">
    {activity.reason && <p className="inspector-reason">{activity.reason}</p>}
    <form className="fixed-event-editor" data-testid="fixed-event-editor" onSubmit={handleFixedSubmit}>
      <label className="check-field"><input type="checkbox" aria-label={locale === "ko" ? "고정 일정" : "Fixed event"} checked={fixedChecked} onChange={(event) => { setFixedChecked(event.currentTarget.checked); setFixedError("") }} />{locale === "ko" ? "일정 보호" : "Protect this stop"}</label>
      {(fixedChecked || activity.fixed) && <label>{locale === "ko" ? "고정 이유" : "Why is this fixed?"}<textarea aria-label={locale === "ko" ? "고정 이유" : "Why is this fixed?"} rows={2} value={fixedReason} onChange={(event) => { setFixedReason(event.target.value); setFixedError("") }} maxLength={1000} placeholder={locale === "ko" ? "예: 예약된 셔틀" : "e.g. Reserved shuttle"} /></label>}
      {fixedError && <p className="form-error" role="alert">{fixedError}</p>}
      {(fixedChecked !== activity.fixed || fixedReason !== (activity.fixedReason ?? "")) && <Button type="submit" size="sm" variant="outline">{locale === "ko" ? "고정 일정 저장" : "Save fixed event"}</Button>}
    </form>
    <dl className="inspector-facts"><div><dt>{t("date")}</dt><dd>{itineraryTime(activity, locale)}</dd></div><div><dt>{isTransportActivity ? t("duration") : t("dwell")}</dt><dd>{activity.durationMinutes === null ? t("unknown") : `${activity.durationMinutes} min`}</dd></div><div><dt>{t("priority")}</dt><dd>{statusLabel(activity, locale)}{activity.fixed ? ` · ${t("fixed")}` : ""}</dd></div>{!isTransportActivity && <div><dt>{t("weather")}</dt><dd><CloudSun size={13} /> {weatherLookup?.status === "forecast" ? weatherCondition(weatherLookup.value.weatherCode, locale) : t("unknown")}</dd></div>}</dl>
    {activity.segments && activity.segments.length > 0 && <details className="transport-reference" open={activity.segments.length <= 2}>
      <summary>{activity.segments.length === 1 ? (locale === "ko" ? "경로 근거" : "Route evidence") : locale === "ko" ? `이동 단계 · ${activity.segments.length}` : `Travel breakdown · ${activity.segments.length}`}</summary>
      <ol className="transport-subsegments">{activity.segments.map((segment) => {
        const segmentFromPlace = segment.fromPlaceId ? trip.places.find((item) => item.id === segment.fromPlaceId) : undefined
        const segmentToPlace = segment.toPlaceId ? trip.places.find((item) => item.id === segment.toPlaceId) : undefined
        const fromName = segmentFromPlace?.name
        const toName = segmentToPlace?.name
        const endpoints = [fromName, toName].filter((value): value is string => Boolean(value)).join(" → ")
        const segmentLookup = routeLookup?.targetId === segment.id ? routeLookup : null
        const activityTransitStops = journeyTransitStopsForSegment(segment)
        return <li key={segment.id} className={selectedSegmentId === segment.id ? "is-selected" : ""} data-segment-id={segment.id} data-selected-segment={selectedSegmentId === segment.id ? "true" : "false"}>
          <div><strong>{modeNames[segment.mode]} · {segmentKinds[segment.kind]}</strong>{endpoints && <span>{endpoints}</span>}</div>
          <small>{segment.durationMinutes === null ? (locale === "ko" ? "소요 시간 미확인" : "Duration unknown") : `${segment.durationMinutes} min`} · {segment.geometryQuality === "unknown" ? (locale === "ko" ? "경로 형태 미확인" : "Geometry unknown") : segment.geometryQuality}</small>
          <dl className="transport-subsegment-facts"><div><dt>{locale === "ko" ? "출발" : "Depart"}</dt><dd>{segment.departure ?? t("unknown")}</dd></div><div><dt>{locale === "ko" ? "도착" : "Arrive"}</dt><dd>{segment.arrival ?? t("unknown")}</dd></div>{segment.kind === "ride" && <><div><dt>{locale === "ko" ? "승차" : "Board"}</dt><dd>{segment.boardAt ?? t("unknown")}</dd></div><div><dt>{locale === "ko" ? "하차" : "Exit"}</dt><dd>{segment.exitAt ?? t("unknown")}</dd></div></>}</dl>
          <button type="button" className="segment-map-focus" data-testid="focus-segment-on-map" aria-label={locale === "ko" ? "지도 · 이 구간을 지도에 표시" : "Map · Show this segment on the map"} aria-pressed={selectedSegmentId === segment.id} onClick={() => onSelectSegment(segment.id)}><MapPin size={12} aria-hidden="true" />{locale === "ko" ? "지도" : "Map"}</button>
          {activityTransitStops.length > 0 && <div className="segment-transit-stops activity-transit-stops" aria-label={locale === "ko" ? "정류장 순서 및 위치 근거" : "Stop order and map evidence"} data-testid="activity-transit-stop-sequence">
            <h4>{locale === "ko" ? `정류장 · ${activityTransitStops.length}` : `Stops · ${activityTransitStops.length}`}</h4>
            <ol>{activityTransitStops.map((stop, stopIndex) => <li key={stop.id}>
              <span className="transit-stop-sequence-number">{String(stop.sequence).padStart(2, "0")}</span>
              {activityTransitStops.length > 1 && (stopIndex === 0 || stopIndex === activityTransitStops.length - 1) && <span className={`transit-stop-role ${stopIndex === 0 ? "boarding" : "exit"}`}>{stopIndex === 0 ? locale === "ko" ? "승차" : "BOARD" : locale === "ko" ? "하차" : "EXIT"}</span>}
              <span className="transit-stop-name">{transitStopDisplayName(stop, locale)}<small>{stop.platform ? `${locale === "ko" ? "승강장" : "Platform"} ${stop.platform} · ` : ""}{stop.coordinateQuality === "unknown" || !stop.coordinate ? locale === "ko" ? "지도 위치 미확인" : "map point unknown" : locale === "ko" ? "위치 참고" : "reference point"}</small></span>
            </li>)}</ol>
            {activityTransitStops.some((stop) => stop.attribution || stop.license) && <small className="transit-stop-source">{activityTransitStops.flatMap((stop) => [stop.attribution, stop.license]).filter((value, index, all): value is string => Boolean(value) && all.indexOf(value) === index).join(" · ")}</small>}
          </div>}
          {segment.sourceUrl && <a href={segment.sourceUrl} target="_blank" rel="noopener noreferrer">{segment.sourceName ?? (locale === "ko" ? "경로 출처" : "Route source")} ↗</a>}
          {segment.geometrySourceUrl && <p className="geometry-source"><a href={segment.geometrySourceUrl} target="_blank" rel="noopener noreferrer">{segment.geometrySourceName ?? (locale === "ko" ? "경로 형태 출처" : "Geometry source")} · {segment.geometrySourceModel ?? (locale === "ko" ? "경로 참고" : "route reference")} ↗</a>{geometrySourceMetrics(segment, locale)}</p>}
          {segment.operatorPolicy && <p>{segment.operatorPolicy}</p>}
          {segment.note && <p>{segment.note}</p>}
          {segment.kind !== "wait" && segment.kind !== "buffer" && segment.geometryQuality !== "verified" && ["walk", "drive", "taxi", "bike", "unknown"].includes(segment.mode) && <details className="segment-route-reference" open={segmentLookup?.status === "loading" || segmentLookup?.status === "error"}>
            <summary>{segment.geometryQuality === "reference" ? locale === "ko" ? "경로 참조 다시 요청" : "Refresh route reference" : locale === "ko" ? "구간 경로 형태 추가" : "Add route geometry to this segment"}</summary>
            <RouteReferenceControls target={{ kind: "activity-segment", activity, segment }} locale={locale} routeProviderEndpoint={routeProviderEndpoint} routeLookup={segmentLookup} busy={segmentLookup?.status === "loading"} fromCoordinate={segmentFromPlace?.coordinate ?? null} toCoordinate={segmentToPlace?.coordinate ?? null} onRequestRouteReference={onRequestRouteReference} onOpenRouteSettings={onOpenRouteSettings} />
          </details>}
          {(segment.mode === "rail" || segment.mode === "metro") && <MlitRailReference originName={mlitStationEndpointName(segment.boardAt) ?? segmentFromPlace?.localName ?? segmentFromPlace?.name} destinationName={mlitStationEndpointName(segment.exitAt) ?? segmentToPlace?.localName ?? segmentToPlace?.name} endpointPairs={mlitRailSegmentEndpointNamePairs(segment, trip.places, activity.transport ? { origin: trip.places.find((item) => item.id === activity.transport?.fromPlaceId), destination: trip.places.find((item) => item.id === activity.transport?.toPlaceId) } : undefined)} mode={segment.mode} locale={locale} onApply={(candidate) => onSaveMlitRailReference(dayId, { kind: "activity-segment", activity, segment }, candidate)} />}
        </li>
      })}</ol>
    </details>}
    {place && <section className="inspector-section place-coordinate-section">
      <div className="opening-hours-heading coordinate-heading"><h3>{locale === "ko" ? "지도 점과 출처" : "Map point & source"}</h3><div className="coordinate-heading-actions">{(place.coordinate || coordinateStatus !== "unknown") && <span className={`evidence-pill ${coordinateStatus}`} role="status" aria-live="polite">{coordinateStatus}</span>}<Button type="button" size="sm" variant="outline" onClick={() => onBeginCoordinatePick(place.id)}><MapPin size={14} />{locale === "ko" ? "지도에서 선택" : "Pick on map"}</Button></div></div>
      <p className="coordinate-summary">{place.coordinate ? `${place.coordinate[0].toFixed(5)}, ${place.coordinate[1].toFixed(5)} · ${place.coordinateKind === "venue_entrance" ? (locale === "ko" ? "장소 입구" : "venue entrance") : place.coordinateKind === "facility_proxy" ? (locale === "ko" ? "시설 지점" : "facility point") : place.coordinateKind === "representative_point" ? (locale === "ko" ? "대표 지점" : "representative point") : t("unknown")}` : t("unknown")}</p>
      <details className="place-coordinate-editor">
        <summary>{locale === "ko" ? "좌표 유형과 근거 편집" : "Edit coordinate type and evidence"}</summary>
        <form className="opening-hours-form" onSubmit={handlePlaceCoordinateSubmit}>
          <div className="form-grid"><label>{locale === "ko" ? "경도" : "Longitude"}<input name="coordinateLongitude" type="number" min="-180" max="180" step="any" inputMode="decimal" value={coordinateValues.longitude} onChange={(event) => updateCoordinateValue("longitude", event.target.value)} /></label><label>{locale === "ko" ? "위도" : "Latitude"}<input name="coordinateLatitude" type="number" min="-90" max="90" step="any" inputMode="decimal" value={coordinateValues.latitude} onChange={(event) => updateCoordinateValue("latitude", event.target.value)} /></label></div>
          <label>{locale === "ko" ? "지도 점 유형" : "Map point type"}<select name="coordinateKind" value={coordinateValues.kind} onChange={(event) => updateCoordinateValue("kind", event.target.value as PlaceCoordinateKind | "")}><option value="">{locale === "ko" ? "유형 미확인" : "Unknown point type"}</option><option value="representative_point">{locale === "ko" ? "대표 지점" : "Representative point"}</option><option value="facility_proxy">{locale === "ko" ? "시설 지점" : "Facility point"}</option><option value="venue_entrance">{locale === "ko" ? "장소 입구" : "Venue entrance"}</option></select></label>
          <label>{locale === "ko" ? "근거 상태" : "Evidence status"}<select name="coordinateStatus" value={coordinateValues.status} onChange={(event) => updateCoordinateValue("status", event.target.value as EvidenceStatus)}>{(["verified", "planned", "estimate", "unverified", "stale", "conflict", "unknown"] as const).map((status) => <option key={status} value={status}>{status}</option>)}</select></label>
          <label>{locale === "ko" ? "공식 또는 참고 출처 (HTTPS)" : "Official or reference source (HTTPS)"}<input name="coordinateSourceUrl" type="url" inputMode="url" placeholder="https://" value={coordinateValues.sourceUrl} onChange={(event) => updateCoordinateValue("sourceUrl", event.target.value)} /></label>
          <div className="opening-hours-grid"><label>{locale === "ko" ? "확인 날짜" : "Checked on"}<input name="coordinateCheckedOn" type="date" value={coordinateValues.checkedOn} onChange={(event) => updateCoordinateValue("checkedOn", event.target.value)} /></label><label>{locale === "ko" ? "유효 종료일" : "Valid until"}<input name="coordinateValidUntil" type="date" value={coordinateValues.validUntil} onChange={(event) => updateCoordinateValue("validUntil", event.target.value)} /></label></div>
          <p className="opening-hours-note">{locale === "ko" ? "지도에서 선택한 점은 추정치로 저장됩니다. 대표 지점과 시설 지점은 장소 입구가 아닙니다. 확인된 좌표에는 HTTPS 출처와 확인 날짜가 필요합니다. 비우고 저장하면 지도 점을 제거합니다." : "Points selected on the map are saved as estimates. Representative and facility points are not venue entrances. Verified coordinates need an HTTPS source and checked date. Leave both coordinates blank to remove the active map point."}</p>
          {coordinateError && <p className="form-error" role="alert">{coordinateError}</p>}
          <Button type="submit" size="sm" variant="outline">{locale === "ko" ? "좌표 저장" : "Save map point"}</Button>
        </form>
      </details>
    </section>}
    {activity.transport ? <>
    <details className="operator-schedule-editor" data-testid="operator-schedule-editor">
      <summary><span>{locale === "ko" ? "운영사 시간표 사실" : "Operator timetable facts"}</span><span className={`evidence-pill ${operatorScheduleStatus}`}>{operatorScheduleEvidence.length ? `${locale === "ko" ? "정적" : "Static"} · ${operatorScheduleNeedsRecheck ? locale === "ko" ? "여행 전 재확인" : "Recheck before trip" : operatorScheduleStatus}` : t("unknown")}</span></summary>
      {activity.transport.operatorSchedule && <div className="operator-schedule-saved">
        <dl className="operator-schedule-facts">
          <div><dt>{locale === "ko" ? "출발" : "Depart"}</dt><dd>{activity.transport.operatorSchedule.departure ?? t("unknown")}</dd></div>
          <div><dt>{locale === "ko" ? "도착" : "Arrive"}</dt><dd>{activity.transport.operatorSchedule.arrival ?? t("unknown")}</dd></div>
          <div><dt>{locale === "ko" ? "이동" : "Ride"}</dt><dd>{activity.transport.operatorSchedule.durationMinutes === null ? t("unknown") : `${activity.transport.operatorSchedule.durationMinutes} min`}</dd></div>
          <div><dt>{locale === "ko" ? "승차" : "Board"}</dt><dd>{activity.transport.operatorSchedule.boardAt ?? t("unknown")}</dd></div>
          <div><dt>{locale === "ko" ? "하차" : "Exit"}</dt><dd>{activity.transport.operatorSchedule.exitAt ?? t("unknown")}</dd></div>
          <div><dt>{locale === "ko" ? "요금" : "Fare"}</dt><dd>{activity.transport.operatorSchedule.fareNote ?? t("unknown")}</dd></div>
          <div className="operator-schedule-rule"><dt>{locale === "ko" ? "운영사 규칙" : "Operator rule"}</dt><dd>{activity.transport.operatorSchedule.operatorPolicy ?? t("unknown")}</dd></div>
        </dl>
        <p className="opening-hours-note">{locale === "ko" ? "정적 시간표 참고입니다. 지도 경로는 바뀌지 않으며 실시간 운행 상태는 확인하지 않습니다." : "Static timetable reference. Route geometry is unchanged; live service status is not checked."}</p>
      </div>}
      <details
        className="operator-schedule-edit"
        data-testid="operator-schedule-edit"
        open={operatorScheduleEditorOpen}
        onToggle={(event) => setOperatorScheduleEditorOpen(event.currentTarget.open)}
      >
        <summary>{activity.transport.operatorSchedule
          ? locale === "ko" ? "시간표 사실 편집" : "Edit timetable facts"
          : locale === "ko" ? "시간표 사실 추가" : "Add timetable facts"}</summary>
      <form className="opening-hours-form operator-schedule-form" onSubmit={handleOperatorScheduleSubmit}>
        <div className="opening-hours-grid">
          <label>{locale === "ko" ? "출발" : "Departure"}<input aria-label={locale === "ko" ? "출발" : "Departure"} type="time" value={operatorScheduleValues.departure} onChange={(event) => updateOperatorScheduleValue("departure", event.target.value)} /></label>
          <label>{locale === "ko" ? "도착" : "Arrival"}<input aria-label={locale === "ko" ? "도착" : "Arrival"} type="time" value={operatorScheduleValues.arrival} onChange={(event) => updateOperatorScheduleValue("arrival", event.target.value)} /></label>
        </div>
        <div className="opening-hours-grid">
          <label>{locale === "ko" ? "이동 시간 (분)" : "Ride minutes"}<input aria-label={locale === "ko" ? "이동 시간 (분)" : "Ride minutes"} type="number" min="0" max="2880" step="1" inputMode="numeric" value={operatorScheduleValues.durationMinutes} onChange={(event) => updateOperatorScheduleValue("durationMinutes", event.target.value)} /></label>
          <label>{locale === "ko" ? "근거 상태" : "Evidence status"}<select aria-label={locale === "ko" ? "근거 상태" : "Evidence status"} value={operatorScheduleValues.status} onChange={(event) => updateOperatorScheduleValue("status", event.target.value as EvidenceStatus)}>{(["verified", "planned", "estimate", "unverified", "stale", "conflict", "unknown"] as const).map((status) => <option key={status} value={status}>{status}</option>)}</select></label>
        </div>
        <label>{locale === "ko" ? "승차 정류장 / 승강장" : "Boarding stop / stand"}<input aria-label={locale === "ko" ? "승차 정류장 / 승강장" : "Boarding stop / stand"} maxLength={1000} value={operatorScheduleValues.boardAt} onChange={(event) => updateOperatorScheduleValue("boardAt", event.target.value)} /></label>
        <label>{locale === "ko" ? "하차 정류장" : "Exit stop"}<input aria-label={locale === "ko" ? "하차 정류장" : "Exit stop"} maxLength={1000} value={operatorScheduleValues.exitAt} onChange={(event) => updateOperatorScheduleValue("exitAt", event.target.value)} /></label>
        <label>{locale === "ko" ? "요금 참고" : "Fare note"}<input aria-label={locale === "ko" ? "요금 참고" : "Fare note"} maxLength={1000} value={operatorScheduleValues.fareNote} onChange={(event) => updateOperatorScheduleValue("fareNote", event.target.value)} placeholder={locale === "ko" ? "1인 1회 요금; 가족 합계는 별도 계산" : "Per person, one way; family total not calculated"} /></label>
        <label>{locale === "ko" ? "운영사 규칙 / 참고" : "Operator rule / note"}<textarea aria-label={locale === "ko" ? "운영사 규칙 / 참고" : "Operator rule / note"} rows={2} maxLength={3000} value={operatorScheduleValues.operatorPolicy} onChange={(event) => updateOperatorScheduleValue("operatorPolicy", event.target.value)} /></label>
        <label>{locale === "ko" ? "출처 이름" : "Source name"}<input aria-label={locale === "ko" ? "출처 이름" : "Source name"} maxLength={240} value={operatorScheduleValues.sourceName} onChange={(event) => updateOperatorScheduleValue("sourceName", event.target.value)} /></label>
        <label>{locale === "ko" ? "공식 또는 참고 출처 (HTTPS)" : "Official or reference source (HTTPS)"}<input aria-label={locale === "ko" ? "공식 또는 참고 출처 (HTTPS)" : "Official or reference source (HTTPS)"} type="url" inputMode="url" placeholder="https://" value={operatorScheduleValues.sourceUrl} onChange={(event) => updateOperatorScheduleValue("sourceUrl", event.target.value)} /></label>
        <details className="operator-schedule-fare-source">
          <summary>{locale === "ko" ? "요금 출처가 다를 때" : "Different fare source"}</summary>
          <label>{locale === "ko" ? "요금 출처 이름" : "Fare source name"}<input aria-label={locale === "ko" ? "요금 출처 이름" : "Fare source name"} maxLength={240} value={operatorScheduleValues.fareSourceName} onChange={(event) => updateOperatorScheduleValue("fareSourceName", event.target.value)} /></label>
          <label>{locale === "ko" ? "요금 출처 (HTTPS)" : "Fare source (HTTPS)"}<input aria-label={locale === "ko" ? "요금 출처 (HTTPS)" : "Fare source (HTTPS)"} type="url" inputMode="url" placeholder="https://" value={operatorScheduleValues.fareSourceUrl} onChange={(event) => updateOperatorScheduleValue("fareSourceUrl", event.target.value)} /></label>
        </details>
        <div className="opening-hours-grid">
          <label>{locale === "ko" ? "확인 날짜" : "Checked on"}<input aria-label={locale === "ko" ? "확인 날짜" : "Checked on"} type="date" value={operatorScheduleValues.checkedOn} onChange={(event) => updateOperatorScheduleValue("checkedOn", event.target.value)} /></label>
          <label>{locale === "ko" ? "다시 확인할 날짜" : "Recheck after"}<input aria-label={locale === "ko" ? "다시 확인할 날짜" : "Recheck after"} type="date" value={operatorScheduleValues.validUntil} onChange={(event) => updateOperatorScheduleValue("validUntil", event.target.value)} /></label>
        </div>
        <p className="opening-hours-note">{locale === "ko" ? "출처가 있는 사실만 저장됩니다. 비어 있는 항목은 미확인으로 남습니다. 일정 시간, 지도 경로, 실시간 상태는 변경되지 않습니다." : "Only entered facts are saved. Blank fields stay unknown. This does not change the itinerary window, route geometry or live status."}</p>
        {operatorScheduleError && <p className="form-error" role="alert">{operatorScheduleError}</p>}
        <Button type="submit" size="sm" variant="outline">{locale === "ko" ? "시간표 사실 저장" : "Save timetable facts"}</Button>
      </form>
      </details>
    </details>
    {(activity.transport.departureOptions?.length || activity.transport.arrivalOptions?.length || activity.transport.boardingCutoffMinutes !== null && activity.transport.boardingCutoffMinutes !== undefined) && <details className="transport-reference">
      <summary>{locale === "ko" ? "가져온 운행 참고 · 실시간 아님" : "Imported service reference · not live"} <span className={`evidence-pill ${activity.transport.serviceStatus ?? "unknown"}`}>{activity.transport.serviceStatus ?? t("unknown")}</span></summary>
      <div className="transport-schedule-options">
        {activity.transport.boardingCutoffMinutes !== null && activity.transport.boardingCutoffMinutes !== undefined && <p>{locale === "ko" ? "승차 마감" : "Boarding cutoff"}: {activity.transport.boardingCutoffMinutes} min</p>}
        {activity.transport.departureOptions && activity.transport.departureOptions.length > 0 && <p><strong>{locale === "ko" ? "출발 참고" : "Departure references"}</strong><span>{activity.transport.departureOptions.join(" · ")}</span></p>}
        {activity.transport.arrivalOptions && activity.transport.arrivalOptions.length > 0 && <p><strong>{locale === "ko" ? "도착 참고" : "Arrival references"}</strong><span>{activity.transport.arrivalOptions.join(" · ")}</span></p>}
      </div>
    </details>}
    {activity.transport.operatorPolicy && !activity.segments?.some((segment) => segment.operatorPolicy) && <p className="transport-policy-note">{activity.transport.operatorPolicy}</p>}
    {activity.transport.sourceUrl && !activity.segments?.some((segment) => segment.sourceUrl) && <a className="transport-source-link" href={activity.transport.sourceUrl} target="_blank" rel="noopener noreferrer">{activity.transport.sourceName ?? "Source"} ↗</a>}
    <RouteReferenceControls key={`${activity.id}:${activity.transport.mode}`} target={{ kind: "activity", activity }} locale={locale} routeProviderEndpoint={routeProviderEndpoint} routeLookup={routeLookup} fromCoordinate={origin?.coordinate ?? null} toCoordinate={transportDestination?.coordinate ?? null} onRequestRouteReference={onRequestRouteReference} onOpenRouteSettings={onOpenRouteSettings} />
    {(activity.transport.mode === "rail" || activity.transport.mode === "metro") && <MlitRailReference originName={origin?.localName ?? origin?.name} destinationName={transportDestination?.localName ?? transportDestination?.name} mode={activity.transport.mode} locale={locale} onApply={(candidate) => onSaveMlitRailReference(dayId, { kind: "activity", activity }, candidate)} />}
    <TransitFeedImporter mode={activity.transport?.mode ?? null} date={visitDate} targetTime={activity.targetStart} locale={locale} fromCoordinate={origin?.coordinate ?? null} toCoordinate={transportDestination?.coordinate ?? null} fromStopName={activity.transport?.operatorSchedule?.boardAt ?? activity.transport?.boardAt ?? null} toStopName={activity.transport?.operatorSchedule?.exitAt ?? activity.transport?.exitAt ?? null} onApply={(candidate, source) => onSaveGtfsRouteReference(dayId, activity.id, candidate, source)} />
    </> : <>
      <section className="inspector-section opening-hours-section">
        <div className="opening-hours-heading"><h3>{locale === "ko" ? "운영 시간" : "Opening hours"}</h3>{openingStatus !== "unknown" && <span className={`evidence-pill ${openingStatus}`}>{openingStatus}</span>}</div>
        <p>{activity.openingWindow?.opens && activity.openingWindow.closes ? `${activity.openingWindow.opens}–${activity.openingWindow.closes}` : t("unknown")}{openingEvidence?.observedAt ? ` · ${locale === "ko" ? "확인" : "checked"} ${openingEvidence.observedAt.slice(0, 10)}` : ""}</p>
        <details className="opening-hours-editor"><summary>{locale === "ko" ? "시간 및 출처 편집" : "Edit hours and source"}</summary>
          <form className="opening-hours-form" onSubmit={handleOpeningHoursSubmit}>
            <div className="opening-hours-grid">
              <label>{locale === "ko" ? "개장" : "Opens"}<input type="time" value={openingValues.opens} onChange={(event) => updateOpeningValue("opens", event.target.value)} /></label>
              <label>{locale === "ko" ? "폐장" : "Closes"}<input type="time" value={openingValues.closes} onChange={(event) => updateOpeningValue("closes", event.target.value)} /></label>
            </div>
            <label>{locale === "ko" ? "운영 상태" : "Evidence status"}<select value={openingValues.status} onChange={(event) => updateOpeningValue("status", event.target.value as EvidenceStatus)}>
              {(["verified", "planned", "estimate", "unverified", "stale", "conflict", "unknown"] as const).map((status) => <option key={status} value={status}>{status}</option>)}
            </select></label>
            <label>{locale === "ko" ? "공식 또는 참고 출처 (HTTPS)" : "Official or reference source (HTTPS)"}<input type="url" inputMode="url" placeholder="https://" value={openingValues.sourceUrl} onChange={(event) => updateOpeningValue("sourceUrl", event.target.value)} /></label>
            <div className="opening-hours-grid">
              <label>{locale === "ko" ? "확인 날짜" : "Checked on"}<input type="date" value={openingValues.checkedOn} onChange={(event) => updateOpeningValue("checkedOn", event.target.value)} /></label>
              <label>{locale === "ko" ? "유효 종료일" : "Valid until"}<input type="date" value={openingValues.validUntil} onChange={(event) => updateOpeningValue("validUntil", event.target.value)} /></label>
            </div>
            <p className="opening-hours-note">{locale === "ko" ? "출처가 없거나 오래되면 일정 가능성은 미확인으로 남습니다." : "Without a current source, schedule feasibility remains unknown."}</p>
            {openingError && <p className="form-error" role="alert">{openingError}</p>}
            <Button type="submit" size="sm" variant="outline">{locale === "ko" ? "시간 저장" : "Save hours"}</Button>
          </form>
        </details>
      </section>
      <div className="inspector-section"><h3>{t("access")}</h3><dl className="access-grid">{unknownFields.map((field) => {
        const value = place?.familyAccess[field]
        const evidence = place?.evidence.find((item) => item.field === `familyAccess.${field}`)
        const status = evidence?.validUntil && visitDate > evidence.validUntil.slice(0, 10) ? "stale" : evidence?.status ?? (value ? "unverified" : "unknown")
        return <div key={field}><dt>{t(fieldLabel[field])}</dt><dd>{value || t("unknown")}{(value || status !== "unknown") && <> <span className={`evidence-pill ${status}`}>{status}</span></>}</dd></div>
      })}</dl>
        {place && <details className="family-access-editor"><summary>{locale === "ko" ? "가족 접근 정보 및 출처 편집" : "Edit family access facts and sources"}</summary>
          <form className="opening-hours-form family-access-form" onSubmit={handleFamilyAccessSubmit}>
            <label>{locale === "ko" ? "항목" : "Fact"}<select name="accessField" value={accessField} onChange={(event) => { const field = event.target.value as FamilyAccessField; setAccessField(field); setAccessValues(accessInputFor(field)); setAccessError("") }}>
              {unknownFields.map((field) => <option key={field} value={field}>{t(fieldLabel[field])}</option>)}
            </select></label>
            <label>{locale === "ko" ? "접근 정보" : "Access fact"}<textarea name="accessValue" rows={2} maxLength={1000} value={accessValues.value} onChange={(event) => updateAccessValue("value", event.target.value)} placeholder={locale === "ko" ? "예: 엘리베이터 위치와 사용 조건" : "For example, elevator location and conditions"} /></label>
            <label>{locale === "ko" ? "근거 상태" : "Evidence status"}<select name="accessStatus" value={accessValues.status} onChange={(event) => updateAccessValue("status", event.target.value as EvidenceStatus)}>
              {(["verified", "planned", "estimate", "unverified", "stale", "conflict", "unknown"] as const).map((status) => <option key={status} value={status}>{status}</option>)}
            </select></label>
            <label>{locale === "ko" ? "공식 또는 참고 출처 (HTTPS)" : "Official or reference source (HTTPS)"}<input name="accessSourceUrl" type="url" inputMode="url" placeholder="https://" value={accessValues.sourceUrl} onChange={(event) => updateAccessValue("sourceUrl", event.target.value)} /></label>
            <div className="opening-hours-grid">
              <label>{locale === "ko" ? "확인 날짜" : "Checked on"}<input name="accessCheckedOn" type="date" value={accessValues.checkedOn} onChange={(event) => updateAccessValue("checkedOn", event.target.value)} /></label>
              <label>{locale === "ko" ? "유효 종료일" : "Valid until"}<input name="accessValidUntil" type="date" value={accessValues.validUntil} onChange={(event) => updateAccessValue("validUntil", event.target.value)} /></label>
            </div>
            <p className="opening-hours-note">{locale === "ko" ? "항목별로 저장됩니다. 확인되지 않은 정보는 상태와 출처를 함께 표시합니다." : "Each fact is saved separately. Unverified notes keep their evidence status visible."}</p>
            {accessError && <p className="form-error" role="alert">{accessError}</p>}
            <Button type="submit" size="sm" variant="outline">{locale === "ko" ? "접근 정보 저장" : "Save access fact"}</Button>
          </form>
        </details>}
      </div>
    <section className="inspector-section photo-section"><h3>{t("photo")}</h3>
      {privatePhotos.length ? <div className="private-photo-grid">{privatePhotos.map((photo) => <figure className="private-photo-card" key={photo.id} data-testid="private-photo-item">
        <img src={photo.dataUrl} alt={photo.caption || place?.name || activity.title} loading="lazy" />
        <figcaption>{photo.caption || (locale === "ko" ? "설명 없음" : "No caption")}<small>{photo.rights === "creator" ? (locale === "ko" ? "촬영자 확인" : "Creator confirmed") : (locale === "ko" ? "사용 허가 확인" : "Permission confirmed")}</small></figcaption>
        {place && <Button type="button" variant="ghost" size="icon" aria-label={locale === "ko" ? "사진 제거" : "Remove photo"} title={locale === "ko" ? "사진 제거" : "Remove photo"} onClick={() => onRemovePhoto(place.id, photo.id)}><Trash2 size={14} /></Button>}
      </figure>)}</div> : <div className="photo-empty"><span className="photo-placeholder"><MapPin size={17} /></span><span>{place ? t("noPhoto") : (locale === "ko" ? "장소를 연결하면 사진을 첨부할 수 있습니다." : "Connect a place to attach a photo.")}</span></div>}
      {place && <details className="private-photo-editor"><summary>{locale === "ko" ? "이 장소에 사진 첨부" : "Attach a photo to this place"}</summary>
        <form className="opening-hours-form" onSubmit={(event) => void handlePhotoSubmit(event)}>
          <label>{locale === "ko" ? "사진 파일" : "Photo file"}<input name="photo" type="file" accept="image/jpeg,image/png,image/webp" required /></label>
          <label>{locale === "ko" ? "설명 (선택)" : "Caption (optional)"}<input name="caption" maxLength={300} /></label>
          <label>{locale === "ko" ? "사용 권한 근거" : "Rights basis"}<select name="rights" defaultValue="creator"><option value="creator">{locale === "ko" ? "내가 촬영한 사진" : "I created this photo"}</option><option value="permission">{locale === "ko" ? "사용 허가를 받음" : "I have permission to use it"}</option></select></label>
          <label className="check-field"><input name="rightsConfirmed" type="checkbox" required />{locale === "ko" ? "이 사진을 사용할 권리가 있음을 확인합니다." : "I confirm I have the right to use this photo."}</label>
          <p className="opening-hours-note">{locale === "ko" ? "사진은 이 기기에만 저장되고 JPEG로 축소됩니다. 재인코딩하며 EXIF 위치 메타데이터를 제거합니다. Fieldtrip 백업에는 사진이 포함됩니다." : "Photos stay on this device, are resized and re-encoded as JPEG, and have EXIF location metadata removed. Fieldtrip backups include the photo."}</p>
          {photoError && <p className="form-error" role="alert">{photoError}</p>}
          <Button type="submit" size="sm" variant="outline" disabled={photoBusy || (trip.photos?.length ?? 0) >= 8}>{photoBusy ? (locale === "ko" ? "사진 준비 중…" : "Preparing photo…") : (locale === "ko" ? "사진 저장" : "Save photo")}</Button>
        </form>
      </details>}
    </section>
    </>}
    <div className="inspector-section"><h3>{t("evidence")}</h3>{fieldEvidence.length ? fieldEvidence.map((evidence) => <div className="evidence-item" key={evidence.id}><span className={`evidence-dot evidence-${evidence.status}`} /><span><strong>{evidenceFieldLabel(evidence.field)}</strong><small>{evidence.status} · {evidence.observedAt ?? t("unknown")}</small>{evidence.note && <small>{evidence.note}</small>}{evidence.sourceUrl && <a href={evidence.sourceUrl} target="_blank" rel="noopener noreferrer">{evidence.sourceName ?? "Source"} ↗</a>}</span></div>) : <p>{t("noEvidence")}</p>}</div>
    {activity.notes && <div className="inspector-section"><h3>{locale === "ko" ? "현장 메모" : "Field notes"}</h3><p className="field-notes">{activity.notes}</p></div>}
    {activity.operationalNotes && Object.values(activity.operationalNotes).some(Boolean) && <div className="inspector-section operational-guidance">
      <h3>{locale === "ko" ? "가져온 현장 안내" : "Imported field guidance"}</h3>
      {activity.operationalNotes.onSite && <p className="operational-note"><strong>{locale === "ko" ? "현장 안내" : "On-site notes"}</strong><span>{activity.operationalNotes.onSite}</span></p>}
      {activity.operationalNotes.action && <p className="operational-note"><strong>{locale === "ko" ? "실행 참고" : "Runbook action"}</strong><span>{activity.operationalNotes.action}</span></p>}
      {activity.operationalNotes.decision && <p className="operational-note"><strong>{locale === "ko" ? "계획 결정" : "Planning decision"}</strong><span>{activity.operationalNotes.decision}</span></p>}
      {activity.operationalNotes.guideDecision && <p className="operational-note"><strong>{locale === "ko" ? "현장 안내 결정" : "Field-guide decision"}</strong><span>{activity.operationalNotes.guideDecision}</span></p>}
      {activity.operationalNotes.sourceLabel && <small>{locale === "ko" ? "가져온 원본 상태 표기" : "Imported source label"}: {activity.operationalNotes.sourceLabel}</small>}
    </div>}
    {!isTransportActivity && <><div className="inspector-section"><h3>{t("meals")}</h3><p>{activity.kind === "rest" || activity.kind === "meal" ? activity.notes || t("unknown") : t("unknown")}</p></div><section className="inspector-section weather-section" aria-label={t("weather")}>
      <h3>{t("weather")}</h3>
      {weatherLookup?.status === "forecast" ? <div className="weather-forecast-card" role="status">
        <div className="weather-forecast-heading"><CloudSun size={15} /><strong>{weatherCondition(weatherLookup.value.weatherCode, locale)}</strong><span className="evidence-pill estimate">{locale === "ko" ? "예보" : "Forecast"}</span></div>
        <dl className="weather-forecast-values">
          <div><dt>{locale === "ko" ? "최고 / 최저" : "High / low"}</dt><dd>{weatherLookup.value.maximumCelsius === null || weatherLookup.value.minimumCelsius === null ? t("unknown") : `${Math.round(weatherLookup.value.maximumCelsius)}° / ${Math.round(weatherLookup.value.minimumCelsius)}°C`}</dd></div>
          <div><dt>{locale === "ko" ? "강수 확률" : "Precipitation chance"}</dt><dd>{weatherLookup.value.precipitationProbability === null ? t("unknown") : `${Math.round(weatherLookup.value.precipitationProbability)}%`}</dd></div>
          <div><dt>{locale === "ko" ? "적설" : "Snowfall"}</dt><dd>{weatherLookup.value.snowfallCentimeters === null ? t("unknown") : `${weatherLookup.value.snowfallCentimeters} cm`}</dd></div>
          <div><dt>{locale === "ko" ? "최대 풍속" : "Max wind"}</dt><dd>{weatherLookup.value.maximumWindKmh === null ? t("unknown") : `${Math.round(weatherLookup.value.maximumWindKmh)} km/h`}</dd></div>
        </dl>
        <small>{locale === "ko" ? "가져온 시각" : "Fetched"} {new Date(weatherLookup.value.fetchedAt).toLocaleString(locale === "ko" ? "ko-KR" : "en-US", { dateStyle: "medium", timeStyle: "short" })}</small>
      </div> : <p>{weatherUnavailable ? weatherUnavailableCopy(weatherUnavailable, locale) : weatherLookup?.status === "unavailable" ? weatherUnavailableCopy(weatherLookup.reason, locale) : locale === "ko" ? "예보를 요청할 때까지 날씨는 미확인입니다." : "Weather stays unknown until you request a forecast."}</p>}
      {weatherError && <p className="form-error" role="alert">{weatherError}</p>}
      <Button type="button" size="sm" variant="outline" disabled={Boolean(weatherUnavailable) || weatherLoading} onClick={() => void requestWeatherForecast()}>{weatherLoading ? (locale === "ko" ? "예보 요청 중…" : "Loading forecast…") : locale === "ko" ? "날씨 예보 가져오기" : "Get weather forecast"}</Button>
      {place?.coordinate && <small className="weather-coordinate-status">{locale === "ko" ? "장소 좌표 상태" : "Location coordinate status"}: {coordinateEvidence?.status ?? "unverified"}</small>}
      <p className="weather-privacy-note">{locale === "ko" ? "요청을 누르면 이 장소의 위도·경도와 여행 시간대를 Open-Meteo로 전송해 16일 예보를 가져옵니다. 선택한 날짜는 이 기기에서 찾으며 활동명, 예약, 메모는 전송하지 않습니다. 무료 API는 개인 비상업용으로만 사용할 수 있습니다." : "When requested, this location’s latitude/longitude and trip time zone go to Open-Meteo for a 16-day forecast. The selected date is matched on this device; activity titles, bookings and notes are not sent. The free API is for personal, non-commercial use."}</p>
      <p className="weather-attribution"><a href={openMeteoAttributionUrl} target="_blank" rel="noopener noreferrer">Weather data: Open-Meteo ↗</a> · <a href={openMeteoLicenseUrl} target="_blank" rel="noopener noreferrer">CC BY 4.0</a> · <a href={openMeteoTermsUrl} target="_blank" rel="noopener noreferrer">Terms</a></p>
    </section></>}
    {place?.address && <p className="address-line"><MapPin size={13} /> {place.address}</p>}
    <Button className="directions-button" onClick={onDirections}><Compass size={15} /> {t("navigation")}</Button>
    <small className="inspector-private">{trip.legacySource ? "Legacy fields preserved in this trip’s export." : t("private")}</small>
  </div>
}

function RouteReferenceControls({ target, locale, routeProviderEndpoint, routeLookup, busy, fromCoordinate, toCoordinate, onRequestRouteReference, onOpenRouteSettings }: { target: RouteReferenceTarget; locale: Locale; routeProviderEndpoint: string; routeLookup: RouteLookupState; busy?: boolean; fromCoordinate: Place["coordinate"]; toCoordinate: Place["coordinate"]; onRequestRouteReference: (target: RouteReferenceTarget, model: ValhallaTravelModel) => void; onOpenRouteSettings: () => void }) {
  const mode = target.kind === "segment" || target.kind === "activity-segment" ? target.segment.mode : target.kind === "leg" ? target.leg.mode : target.activity.transport?.mode ?? "unknown"
  const osrmFoot = /\/route\/v1\/foot\/?$/i.test(new URL(routeProviderEndpoint || "https://invalid.local").pathname)
  const defaultModel: ValhallaTravelModel = osrmFoot ? "pedestrian" : mode === "walk" ? "pedestrian" : mode === "drive" || mode === "taxi" ? "auto" : mode === "bike" ? "bicycle" : "multimodal"
  const [modelChoice, setModelChoice] = useState<{ endpoint: string; model: ValhallaTravelModel } | null>(null)
  const model = modelChoice?.endpoint === routeProviderEndpoint ? modelChoice.model : defaultModel
  const routeLookupBusy = busy ?? routeLookup?.status === "loading"
  let endpointHost = ""
  try { endpointHost = new URL(routeProviderEndpoint).host } catch { /* Invalid values are rejected before they are saved. */ }
  return <section className="route-provider-controls" aria-label={locale === "ko" ? "경로 참조 요청" : "Route reference request"}>
    <h3>{locale === "ko" ? "경로 형태 참조" : "Route geometry reference"}</h3>
    <label>{locale === "ko" ? "경로 계산 방식" : "Routing model"}<select aria-label="Routing model" value={model} onChange={(event) => setModelChoice({ endpoint: routeProviderEndpoint, model: event.target.value as ValhallaTravelModel })}>
      <option value="pedestrian">{locale === "ko" ? "보행 네트워크" : "Walking network"}</option>
      <option value="auto" disabled={osrmFoot}>{locale === "ko" ? "도로망" : "Road network"}</option>
      <option value="bicycle" disabled={osrmFoot}>{locale === "ko" ? "자전거 네트워크" : "Bicycle network"}</option>
      <option value="multimodal" disabled={osrmFoot}>{locale === "ko" ? "대중교통 + 보행" : "Transit + walking"}</option>
    </select></label>
    <p>{routeProviderEndpoint
      ? (locale === "ko" ? `${endpointHost}에 출발·도착 좌표를 전송합니다. 요청 시에만 전송되며 결과는 일정·운행 확인이 아닌 경로 참조입니다.` : `Sends both stop coordinates to ${endpointHost} only when you request it. The result is a geometry reference, not a confirmed schedule or service.`)
      : (locale === "ko" ? "요청 전에 More에서 신뢰하는 Valhalla 또는 로컬 OSRM endpoint를 설정하세요." : "Configure a Valhalla or local OSRM endpoint you trust in More before requesting a route.")}</p>
    <small>{locale === "ko" ? "외부 endpoint는 이 앱 출처의 CORS 요청을 허용해야 합니다." : "External endpoints must allow this app origin through CORS."}</small>
    {!routeProviderEndpoint && <Button type="button" size="sm" variant="outline" onClick={onOpenRouteSettings}>{locale === "ko" ? "More에서 설정" : "Configure in More"}</Button>}
    <Button type="button" size="sm" disabled={!routeProviderEndpoint || !fromCoordinate || !toCoordinate || routeLookupBusy} onClick={() => onRequestRouteReference(target, model)}>{routeLookupBusy ? (locale === "ko" ? "요청 중…" : "Requesting…") : (locale === "ko" ? "경로 참조 요청" : "Request route reference")}</Button>
    {(!fromCoordinate || !toCoordinate) && <small>{locale === "ko" ? "출발지와 도착지 모두 지도 좌표가 필요합니다." : "Both stops need map coordinates."}</small>}
    {routeLookup && <p className={routeLookup.status === "error" ? "form-error" : "route-request-status"} role={routeLookup.status === "error" ? "alert" : "status"}>{routeLookup.message}</p>}
  </section>
}

function TransitFeedImporter({ mode, date, targetTime, locale, fromCoordinate, toCoordinate, fromStopName, toStopName, onApply }: { mode: TransportMode | null; date: string; targetTime: string | null; locale: Locale; fromCoordinate: Place["coordinate"]; toCoordinate: Place["coordinate"]; fromStopName?: string | null; toStopName?: string | null; onApply: (candidate: GtfsRouteCandidate, source: GtfsRouteSource) => boolean }) {
  const [feed, setFeed] = useState<GtfsFeed | null>(null)
  const [fileSha256, setFileSha256] = useState("")
  const [sourceUrl, setSourceUrl] = useState("")
  const [licenseName, setLicenseName] = useState("")
  const [licenseUrl, setLicenseUrl] = useState("")
  const [attribution, setAttribution] = useState("")
  const [permissionConfirmed, setPermissionConfirmed] = useState(false)
  const [candidates, setCandidates] = useState<GtfsRouteCandidate[]>([])
  const [error, setError] = useState("")
  const [status, setStatus] = useState("")
  const [isParsing, setIsParsing] = useState(false)
  const [isMatching, setIsMatching] = useState(false)

  if (!mode || !["rail", "metro", "bus", "shuttle", "ropeway", "ferry"].includes(mode)) return null

  const handleFeedFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0]
    setFeed(null)
    setFileSha256("")
    setCandidates([])
    setError("")
    setStatus("")
    if (!file) return
    setIsParsing(true)
    try {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
      const [parsed, hash] = await Promise.all([
        file.arrayBuffer().then((buffer) => parseGtfsScheduleZip(new Uint8Array(buffer))),
        sha256Blob(file),
      ])
      setFeed(parsed)
      setFileSha256(hash)
      setSourceUrl(parsed.summary.publisherUrl?.startsWith("https://") ? parsed.summary.publisherUrl : "")
      setLicenseName(parsed.summary.licenseNames[0] ?? "")
      setLicenseUrl(parsed.summary.licenseUrls[0] ?? "")
      setAttribution(parsed.summary.publisherName)
      setStatus(locale === "ko"
        ? `이 기기에서 확인했습니다 · 정류장 ${parsed.summary.stopCount} · 노선 ${parsed.summary.routeCount} · 운행 ${parsed.summary.tripCount} · 경로 형태 ${parsed.summary.shapeCount}`
        : `Read on this device · ${parsed.summary.stopCount} stops · ${parsed.summary.routeCount} routes · ${parsed.summary.tripCount} trips · ${parsed.summary.shapeCount} shapes`)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : locale === "ko" ? "GTFS 파일을 읽지 못했습니다." : "Could not read this GTFS file.")
    } finally {
      setIsParsing(false)
    }
  }

  const findMatches = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setError("")
    setCandidates([])
    if (!feed || (!fromCoordinate && !hasMeaningfulGtfsStopName(fromStopName)) || (!toCoordinate && !hasMeaningfulGtfsStopName(toStopName))) {
      setError(locale === "ko" ? "각 출발·도착점에 지도 좌표 또는 명시된 승차·하차 정류장이 필요합니다." : "Each endpoint needs a map point or an explicit boarding/exit stop.")
      return
    }
    let feedSource: URL
    let licenseSource: URL
    try {
      feedSource = new URL(sourceUrl)
      licenseSource = new URL(licenseUrl)
    } catch {
      setError(locale === "ko" ? "HTTPS 데이터 출처와 라이선스 URL을 입력하세요." : "Enter an HTTPS feed source and license URL.")
      return
    }
    if (feedSource.protocol !== "https:" || licenseSource.protocol !== "https:" || !licenseName.trim() || !attribution.trim() || !permissionConfirmed) {
      setError(locale === "ko" ? "HTTPS 출처, 라이선스, 표시 문구와 사용 권한 확인이 필요합니다." : "Provide HTTPS source and license URLs, a license name and attribution, and confirm permission to use the feed.")
      return
    }
    setIsMatching(true)
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
    try {
      const targetMode = mode === "shuttle" ? "bus" : mode
      const found = findGtfsRouteCandidates(feed, { mode: targetMode, from: fromCoordinate, to: toCoordinate, fromStopName, toStopName, date, targetTime })
      setCandidates(found)
      setStatus(found.length
        ? (locale === "ko" ? `${found.length}개 순서 경로를 찾았습니다. 출발·하차 정류장과 날짜를 확인하세요.` : `${found.length} ordered journeys found. Check boarding, exit, and feed dates.`)
        : hasMeaningfulGtfsStopName(fromStopName) || hasMeaningfulGtfsStopName(toStopName)
          ? (locale === "ko" ? "명시된 승차·하차 정류장과 순서가 일치하는 경로가 없습니다. 좌표 근처의 다른 정류장으로 대체하지 않았습니다." : "No ordered route matches the explicit boarding/exit stop names. Nearby stops were not substituted.")
          : (locale === "ko" ? "두 지도 점에서 2km 이내에 출발 후 도착하는 경로가 없습니다." : "No ordered route matched stops within 2 km of both map points."))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : locale === "ko" ? "정류장 조합을 찾지 못했습니다." : "Could not match the stops.")
    } finally {
      setIsMatching(false)
    }
  }

  const applyCandidate = (candidate: GtfsRouteCandidate) => {
    if (!feed || !fileSha256) return
    const saved = onApply(candidate, { sourceUrl, licenseName: licenseName.trim(), licenseUrl, attribution: attribution.trim(), fileSha256, summary: feed.summary })
    if (!saved) setError(locale === "ko" ? "경로를 저장하지 못했습니다. 출처 URL과 선택한 여행을 확인하세요." : "Could not save this reference. Check the HTTPS source and current trip selection.")
  }

  const range = feed?.summary.startDate && feed.summary.endDate ? `${feed.summary.startDate} – ${feed.summary.endDate}` : locale === "ko" ? "기간 미확인" : "date range unknown"
  const routeModeLabels: Partial<Record<TransportMode, string>> = locale === "ko"
    ? { rail: "철도", metro: "지하철", bus: "버스", shuttle: "셔틀", ropeway: "로프웨이", ferry: "페리" }
    : { rail: "Rail", metro: "Metro", bus: "Bus", shuttle: "Shuttle", ropeway: "Ropeway", ferry: "Ferry" }
  return <details className="gtfs-route-importer">
    <summary>{locale === "ko" ? "오프라인 GTFS 시간표에서 찾기" : "Match a local GTFS feed"}</summary>
    <p className="gtfs-route-note">{locale === "ko" ? "ZIP은 이 기기에서만 읽습니다. 일정에 명시된 승차·하차 정류장이 있으면 먼저 대조하고, 없을 때만 좌표 주변 정류장을 제안합니다. 정류장 순서와 날짜를 확인하세요. 자동 네트워크 요청은 없습니다." : "The ZIP stays on this device. Explicit itinerary boarding/exit stops take priority; coordinate-nearby stops are used only when a stop name is absent. Check stop order and feed dates. No network request is made."}</p>
    <form className="gtfs-route-form" onSubmit={(event) => void findMatches(event)}>
      <label>{locale === "ko" ? "GTFS ZIP" : "GTFS ZIP"}<input aria-label="GTFS ZIP" type="file" accept=".zip,application/zip" required onChange={(event) => void handleFeedFile(event)} /></label>
      {feed && <div className="gtfs-feed-summary" role="status"><strong>{feed.summary.publisherName}</strong><span>{locale === "ko" ? "운행 데이터 기간" : "Feed dates"}: {range}{feed.summary.version ? ` · v${feed.summary.version}` : ""}</span></div>}
      <label>{locale === "ko" ? "피드 원본 URL (HTTPS)" : "Feed source URL (HTTPS)"}<input aria-label="Feed source URL (HTTPS)" type="url" inputMode="url" maxLength={2048} placeholder="https://operator.example/gtfs.zip" value={sourceUrl} required onChange={(event) => setSourceUrl(event.target.value)} /></label>
      <div className="gtfs-route-grid"><label>{locale === "ko" ? "라이선스 이름" : "License name"}<input aria-label="License name" maxLength={160} placeholder="CC BY 4.0" value={licenseName} required onChange={(event) => setLicenseName(event.target.value)} /></label><label>{locale === "ko" ? "라이선스 URL (HTTPS)" : "License URL (HTTPS)"}<input aria-label="License URL (HTTPS)" type="url" inputMode="url" maxLength={2048} placeholder="https://…" value={licenseUrl} required onChange={(event) => setLicenseUrl(event.target.value)} /></label></div>
      <label>{locale === "ko" ? "지도에 표시할 출처 문구" : "Attribution to show with the route"}<input aria-label="Route attribution" maxLength={1000} value={attribution} required onChange={(event) => setAttribution(event.target.value)} /></label>
      <label className="check-field"><input type="checkbox" required checked={permissionConfirmed} onChange={(event) => setPermissionConfirmed(event.target.checked)} />{locale === "ko" ? "이 피드를 저장하고 시간표 및 제공된 경로 형태를 사용할 권한이 있음을 확인합니다." : "I have permission to retain this feed and use its timetable and any supplied route shapes."}</label>
      {error && <p className="form-error" role="alert">{error}</p>}
      {status && <p className="gtfs-route-status" role="status">{status}</p>}
      <Button type="submit" size="sm" variant="outline" disabled={!feed || isParsing || isMatching || (!fromCoordinate && !hasMeaningfulGtfsStopName(fromStopName)) || (!toCoordinate && !hasMeaningfulGtfsStopName(toStopName))}>{isParsing ? (locale === "ko" ? "이 기기에서 읽는 중…" : "Reading on this device…") : isMatching ? (locale === "ko" ? "정류장 대조 중…" : "Matching stops…") : locale === "ko" ? "운행 찾기" : "Find services"}</Button>
    </form>
    {candidates.length > 0 && <ol className="gtfs-candidate-list">{candidates.map((candidate) => {
      const validSchedule = candidate.feedCoverage === "covered" && candidate.serviceState === "active" && !candidate.frequencyBased && Boolean(candidate.departure && candidate.arrival)
      const scheduleState = validSchedule
        ? (locale === "ko" ? `${candidate.date} · 시간표 ${candidate.departure ?? "—"}–${candidate.arrival ?? "—"} · 실시간 아님` : `${candidate.date} · Static ${candidate.departure ?? "—"}–${candidate.arrival ?? "—"} · not live`)
        : candidate.feedCoverage === "outside"
          ? (locale === "ko" ? `${candidate.date} · 피드 기간 밖` : `${candidate.date} · travel date outside feed validity`)
          : candidate.serviceState === "inactive"
            ? (locale === "ko" ? `${candidate.date} · 운행 없음` : `${candidate.date} · no service`)
            : candidate.frequencyBased && candidate.feedCoverage === "covered" && candidate.serviceState === "active"
              ? (locale === "ko" ? `${candidate.date} · 운행 간격 서비스 · 고정 출발 시각 미확인` : `${candidate.date} · frequency service · fixed departure times unavailable`)
            : (locale === "ko" ? `${candidate.date} · 시간표 상태 미확인` : `${candidate.date} · schedule status unknown`)
      const geometryState = candidate.geometry && candidate.distanceKm !== null
        ? (locale === "ko" ? `경로 형태 제공 · ${candidate.distanceKm.toFixed(1)} km` : `shape supplied · ${candidate.distanceKm.toFixed(1)} km`)
        : candidate.transitStops.length > 1
          ? (locale === "ko" ? `경로 형태 없음 · ${candidate.transitStops.length}개 정류장 도식 · 실제 경로 미확인` : `shape absent · ${candidate.transitStops.length} stops shown schematically · actual path unknown`)
          : (locale === "ko" ? "경로 형태 미제공 · 지도 경로 미확인" : "shape not supplied · map geometry unknown")
      const routeMode = candidate.routeMode ? routeModeLabels[candidate.routeMode] ?? candidate.routeMode : locale === "ko" ? "수단 미확인" : "Mode unknown"
      const routeName = gtfsRouteDisplayName(candidate, locale)
      const headsign = gtfsDisplayName(candidate.headsign, candidate.headsignLocalName, candidate.headsignKoreanName, locale)
      const originName = gtfsDisplayName(candidate.originName, candidate.originLocalName, candidate.originKoreanName, locale)
      const destinationName = gtfsDisplayName(candidate.destinationName, candidate.destinationLocalName, candidate.destinationKoreanName, locale)
      const endpointMatchLabel = (match: GtfsRouteCandidate["originMatch"], distance: number | null) => {
        const method = match === "name"
          ? locale === "ko" ? "정류장 이름 일치" : "name matched"
          : locale === "ko" ? "좌표 근접" : "near map point"
        if (distance === null) return `${method} · ${locale === "ko" ? "지도 거리 미확인" : "map distance unknown"}`
        return `${method} · ${distance} m`
      }
      const saveLabel = candidate.geometry
        ? locale === "ko" ? `경로 참고 저장 · ${routeName} · ${originName}에서 ${destinationName}까지` : `Use this route reference: ${routeName} from ${originName} to ${destinationName}`
        : locale === "ko" ? `시간표 참고 저장 · ${routeName} · ${originName}에서 ${destinationName}까지` : `Save schedule reference: ${routeName} from ${originName} to ${destinationName}`
      return <li key={candidate.id}>
        <div className="gtfs-candidate-heading"><strong>{routeName}{headsign ? ` · ${headsign}` : ""}</strong><span>{routeMode}{candidate.distanceKm !== null ? ` · ${candidate.distanceKm.toFixed(1)} km` : ""}</span></div>
        <div className="gtfs-candidate-stops">
          <span><strong>{locale === "ko" ? "승차" : "Board"}</strong> {originName}{candidate.originPlatform ? ` · ${candidate.originPlatform}` : ""} <small>{endpointMatchLabel(candidate.originMatch, candidate.originDistanceMeters)}</small></span>
          <span aria-hidden="true">→</span>
          <span><strong>{locale === "ko" ? "하차" : "Exit"}</strong> {destinationName}{candidate.destinationPlatform ? ` · ${candidate.destinationPlatform}` : ""} <small>{endpointMatchLabel(candidate.destinationMatch, candidate.destinationDistanceMeters)}</small></span>
        </div>
        <small>{scheduleState}{candidate.durationMinutes !== null ? ` · ${candidate.durationMinutes} min` : ""} · {geometryState}</small>
        {candidate.transitStops.length > 0 && <details className="gtfs-candidate-sequence"><summary>{locale === "ko" ? `정류장 순서 · ${candidate.transitStops.length}` : `Stop sequence · ${candidate.transitStops.length}`}</summary><ol>{candidate.transitStops.map((stop) => <li key={`${candidate.id}:${stop.id}`}>{gtfsDisplayName(stop.name, stop.localName, stop.koreanName, locale)}{!stop.coordinate && <small>{locale === "ko" ? " · 위치 미확인" : " · location unknown"}</small>}</li>)}</ol></details>}
        <Button type="button" size="sm" variant="outline" aria-label={saveLabel} onClick={() => applyCandidate(candidate)}>{candidate.geometry ? locale === "ko" ? "경로 참고 저장" : "Use this route reference" : locale === "ko" ? "시간표 참고 저장" : "Save schedule reference"}</Button>
      </li>
    })}</ol>}
  </details>
}

function LegInspector({ trip, dayId, visitDate, leg, locale, selectedSegmentId, onSelectSegment, routeProviderEndpoint, routeLookup, onRequestRouteReference, onSaveGtfsRouteReference, onSaveMlitRailReference, onOpenRouteSettings }: { trip: Trip; dayId: string; visitDate: string; leg: RouteLeg; locale: Locale; selectedSegmentId: string | null; onSelectSegment: (segmentId: string) => void; routeProviderEndpoint: string; routeLookup: RouteLookupState; onRequestRouteReference: (target: RouteReferenceTarget, model: ValhallaTravelModel) => void; onSaveGtfsRouteReference: (dayId: string, legId: string, segmentId: string, candidate: GtfsRouteCandidate, source: GtfsRouteSource) => boolean; onSaveMlitRailReference: (dayId: string, target: RouteReferenceTarget, candidate: MlitRailRouteCandidate) => boolean; onOpenRouteSettings: () => void }) {
  const t = (key: LabelKey) => label(locale, key)
  const firstSegment = leg.segments.find((item) => item.fromPlaceId) ?? leg.segments[0]
  const lastSegment = [...leg.segments].reverse().find((item) => item.toPlaceId) ?? leg.segments.at(-1)
  const from = trip.scenarios.flatMap((scenario) => scenario.days).flatMap((day) => day.activities).find((activity) => activity.id === leg.fromActivityId)
  const to = trip.scenarios.flatMap((scenario) => scenario.days).flatMap((day) => day.activities).find((activity) => activity.id === leg.toActivityId)
  const fromPlace = trip.places.find((place) => place.id === firstSegment?.fromPlaceId)
  const toPlace = trip.places.find((place) => place.id === lastSegment?.toPlaceId)
  const displayPlaceName = (place: Place | undefined, fallback: string | null | undefined) => place
    ? locale === "ko" && place.localName ? place.localName : place.name
    : fallback ?? label(locale, "unknown")
  const routeEndpointSummary = `${displayPlaceName(fromPlace, from?.title)} → ${displayPlaceName(toPlace, to?.title)}`
  const continuity = routeContinuitySummary(leg.segments, locale)
  const activeDay = trip.scenarios.find((scenario) => scenario.id === trip.activeScenarioId)?.days.find((item) => item.id === dayId)
  const routeTiming = activeDay ? connectionTiming(activeDay, leg) : null
  const modeNames: Record<TransportMode, string> = locale === "ko"
    ? { walk: "도보", rail: "철도", metro: "지하철", bus: "버스", shuttle: "셔틀", ropeway: "로프웨이", ferry: "페리", flight: "항공", bike: "자전거", drive: "자동차", taxi: "택시", transfer: "환승", unknown: "미확인" }
    : { walk: "Walk", rail: "Rail", metro: "Metro", bus: "Bus", shuttle: "Shuttle", ropeway: "Ropeway", ferry: "Ferry", flight: "Flight", bike: "Bike", drive: "Drive", taxi: "Taxi", transfer: "Transfer", unknown: "Unknown" }
  const segmentKinds: Record<SegmentKind, string> = locale === "ko"
    ? { ride: "승차", walk: "도보", wait: "대기", transfer: "환승", buffer: "여유", unknown: "미확인" }
    : { ride: "Ride", walk: "Walk", wait: "Wait", transfer: "Transfer", buffer: "Buffer", unknown: "Unknown" }
  const geometryLabel = (quality: Segment["geometryQuality"]) => locale === "ko"
    ? ({ verified: "확인됨", reference: "참고 경로", schematic: "도식", unknown: "미확인" } as const)[quality]
    : quality
  return <div className="inspector-body">{leg.label.trim() !== routeEndpointSummary && <p className="inspector-reason">{routeEndpointSummary}</p>}
    {leg.segments.map((segment, segmentIndex) => {
      const segmentMode = segment.mode === "unknown" ? leg.mode : segment.mode
      const segmentFromId = segment.fromPlaceId ?? (leg.segments.length === 1 ? from?.placeId ?? null : null)
      const segmentToId = segment.toPlaceId ?? (leg.segments.length === 1 ? to?.placeId ?? null : null)
      const segmentFromPlace = trip.places.find((place) => place.id === segmentFromId)
      const segmentToPlace = trip.places.find((place) => place.id === segmentToId)
      const stationarySegment = segmentFromId !== null && segmentFromId === segmentToId && ["wait", "transfer", "buffer"].includes(segment.kind)
      const transitRide = segment.kind === "ride" && ["rail", "metro", "bus", "shuttle", "ropeway", "ferry", "flight"].includes(segmentMode)
      const gtfsTransitRide = segment.kind === "ride" && ["rail", "metro", "bus", "shuttle", "ropeway", "ferry"].includes(segmentMode)
      const pickupDropoff = segment.kind === "ride" && ["drive", "taxi"].includes(segmentMode) && Boolean(segment.boardAt || segment.exitAt)
      const showBoardingExit = transitRide || pickupDropoff
      const segmentHeading = segmentMode === segment.kind ? segmentKinds[segment.kind] : `${modeNames[segmentMode]} · ${segmentKinds[segment.kind]}`
      const segmentPlaceName = (place: Place | undefined, fallback: string | null) => place
        ? locale === "ko" && place.localName ? place.localName : place.name
        : fallback ?? t("unknown")
      const entrancePointLabel = (place: Place | undefined) => {
        if (!place?.coordinate) return locale === "ko" ? "좌표 미확인" : "Coordinate unknown"
        const evidence = place.evidence.find((item) => item.field === "coordinate")
        const freshVerifiedEntrance = place.coordinateKind === "venue_entrance"
          && evidence?.status === "verified"
          && (!evidence.validUntil || visitDate <= evidence.validUntil.slice(0, 10))
        return freshVerifiedEntrance
          ? locale === "ko" ? "확인된 입구" : "Verified entrance"
          : place.coordinateKind === "venue_entrance"
            ? locale === "ko" ? "입구 후보 · 미검증" : "Entrance candidate · unverified"
            : locale === "ko" ? "대표 지점 · 입구 미확인" : "Representative point · entrance unconfirmed"
      }
      const segmentLookup = routeLookup?.targetId === segment.id ? routeLookup : null
      const transitStops = journeyTransitStopsForSegment(segment)
      const sourceRouteStopPoints = (segment.routeRelation?.transitStops ?? []).slice().sort((left, right) => left.sequence - right.sequence)
      const journeyStopRange = segment.routeRelation?.journeyStopRange
      const journeyFromStop = journeyStopRange ? sourceRouteStopPoints.find((stop) => stop.id === journeyStopRange.fromStopId) : undefined
      const journeyToStop = journeyStopRange ? sourceRouteStopPoints.find((stop) => stop.id === journeyStopRange.toStopId) : undefined
      const journeyStopRangeLabel = journeyFromStop && journeyToStop
        ? locale === "ko"
          ? `출처 정류장 승차 ${String(journeyFromStop.sequence).padStart(2, "0")} ${journeyFromStop.localName || journeyFromStop.name} → 하차 ${String(journeyToStop.sequence).padStart(2, "0")} ${journeyToStop.localName || journeyToStop.name} · 출처 지도 점 참고, 승하차 플랫폼/입구 미확인`
          : `Source stops · board ${String(journeyFromStop.sequence).padStart(2, "0")} ${journeyFromStop.name} → exit ${String(journeyToStop.sequence).padStart(2, "0")} ${journeyToStop.name} · sourced stop points; platform or entrance unverified`
        : null
      const boardLabel = segment.boardAt || (journeyFromStop
        ? `${journeyFromStop.localName || journeyFromStop.name} · ${locale === "ko" ? "승강장 미확인" : "platform unknown"}`
        : t("unknown"))
      const exitLabel = segment.exitAt || (journeyToStop
        ? `${journeyToStop.localName || journeyToStop.name} · ${locale === "ko" ? "승강장·입구 미확인" : "platform/entrance unknown"}`
        : t("unknown"))
      const sourceRouteStops = segment.routeRelation?.orderedStops ?? sourceRouteStopPoints.map((stop) => transitStopDisplayName(stop, locale))
      const sourceStopsDiffer = sourceRouteStops.length > 0 && (
        sourceRouteStops.length !== transitStops.length
        || sourceRouteStops.some((name, index) => transitStopNamesMatch([name, sourceRouteStopPoints[index]?.name, sourceRouteStopPoints[index]?.localName, sourceRouteStopPoints[index]?.englishName, sourceRouteStopPoints[index]?.koreanName], transitStops[index]) === false)
      )
      const sourceRouteHasMappedPoints = sourceRouteStopPoints.some((stop) => stop.coordinateQuality !== "unknown" && Boolean(stop.coordinate))
      const sourceRouteAttribution = sourceRouteStopPoints.find((stop) => stop.attribution)
      const durationLabel = segment.durationMinutes === null ? t("unknown") : `~${Math.round(segment.durationMinutes)} min · ${segment.durationStatus}`
      const segmentFacts = [
        { key: "depart", label: t("depart"), value: segment.departure ?? "—" },
        { key: "arrive", label: t("arrive"), value: segment.arrival ?? "—" },
        { key: "duration", label: t("duration"), value: durationLabel },
        ...(segment.distanceKm !== null ? [{ key: "distance", label: locale === "ko" ? "거리" : "Distance", value: segment.distanceKm < 1 ? `${Math.round(segment.distanceKm * 1000)} m` : `${segment.distanceKm.toFixed(1)} km` }] : []),
        ...(showBoardingExit ? [
          { key: "boarding", label: pickupDropoff ? locale === "ko" ? "승차 장소" : "Pickup" : t("boarding"), value: pickupDropoff ? segment.boardAt || t("unknown") : boardLabel },
          { key: "exit", label: pickupDropoff ? locale === "ko" ? "하차 장소" : "Drop-off" : t("exit"), value: pickupDropoff ? segment.exitAt || t("unknown") : exitLabel },
        ] : []),
      ]
      const segmentFromName = segmentPlaceName(segmentFromPlace, segment.boardAt)
      const segmentToName = segmentPlaceName(segmentToPlace, segment.exitAt)
      return <section className={`segment-detail${selectedSegmentId === segment.id ? " is-selected" : ""}`} key={segment.id} data-testid="route-segment-detail" data-segment-index={segmentIndex + 1} data-segment-id={segment.id} data-selected-segment={selectedSegmentId === segment.id ? "true" : "false"}><div className="segment-title"><span><i className="segment-step-number" aria-hidden="true">{String(segmentIndex + 1).padStart(2, "0")}</i>{segmentHeading}</span><div className="segment-title-actions"><span className={`evidence-pill ${segment.geometryQuality}`}>{geometryLabel(segment.geometryQuality)}</span><button type="button" className="segment-map-focus" data-testid="focus-segment-on-map" aria-label={locale === "ko" ? "지도 · 이 구간을 지도에 표시" : "Map · Show this segment on the map"} aria-pressed={selectedSegmentId === segment.id} onClick={() => onSelectSegment(segment.id)}><MapPin size={12} aria-hidden="true" />{locale === "ko" ? "지도" : "Map"}</button></div></div>
        <p className={`segment-endpoint-flow${stationarySegment ? " segment-endpoint-at" : ""}`} aria-label={stationarySegment ? `${segmentKinds[segment.kind]} · ${segmentFromName}` : undefined}>{stationarySegment ? <><span>{locale === "ko" ? "위치" : "At"}</span><span>{segmentFromName}</span></> : <><span>{segmentFromName}</span><span aria-hidden="true">→</span><span>{segmentToName}</span></>}</p>
        {(segmentFromPlace || (!stationarySegment && segmentToPlace)) && <small className="segment-endpoint-evidence">{stationarySegment
          ? `${locale === "ko" ? "위치" : "At"}: ${entrancePointLabel(segmentFromPlace)}`
          : [
            segmentFromPlace ? `${locale === "ko" ? "출발점" : "From"}: ${entrancePointLabel(segmentFromPlace)}` : "",
            segmentToPlace ? `${locale === "ko" ? "도착점" : "To"}: ${entrancePointLabel(segmentToPlace)}` : "",
          ].filter(Boolean).join(" · ")}</small>}
        {journeyStopRangeLabel && <small className="segment-endpoint-evidence segment-transit-endpoint-summary">{journeyStopRangeLabel}</small>}
        <dl className="inspector-facts segment-facts">{segmentFacts.map((fact) => <div key={fact.key} data-fact={fact.key}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}</dl>
        {(segment.routeGuidanceSourceUrl || segment.routeGuidanceObservedAt) && <p className="route-guidance-source" data-testid="route-guidance-source"><span>{locale === "ko" ? "안내 근거" : "Guidance source"}</span>{segment.routeGuidanceSourceUrl && <a href={segment.routeGuidanceSourceUrl} target="_blank" rel="noopener noreferrer">{segment.routeGuidanceSourceName ?? (locale === "ko" ? "운영사 안내" : "Operator guidance")} ↗</a>}{segment.routeGuidanceObservedAt && <time dateTime={segment.routeGuidanceObservedAt}>{locale === "ko" ? "확인" : "Observed"} {segment.routeGuidanceObservedAt.slice(0, 10)}</time>}</p>}
        {transitStops.length > 0 && <div className="segment-transit-stops" aria-label={locale === "ko" ? "여정 정류장 순서 및 위치 근거" : "Journey stop sequence and map evidence"} data-testid="journey-transit-stop-sequence">
          <h4>{locale === "ko" ? `여정 정류장 · ${transitStops.length}` : `Journey stops · ${transitStops.length}`}</h4>
          <ol>{transitStops.map((stop, stopIndex) => {
            const hasCoordinate = stop.coordinateQuality !== "unknown" && Boolean(stop.coordinate)
            const quality = !hasCoordinate ? (locale === "ko" ? "지도 위치 미확인" : "map point unknown") : stop.coordinateQuality === "verified" ? (locale === "ko" ? "좌표 확인" : "verified point") : (locale === "ko" ? "위치 참고" : "reference point")
            const stopRole = transitStops.length > 1 && stopIndex === 0 ? "boarding" : transitStops.length > 1 && stopIndex === transitStops.length - 1 ? "exit" : null
            return <li key={stop.id} data-coordinate-quality={stop.coordinateQuality}>
              <span className="transit-stop-sequence-number">{String(stop.sequence).padStart(2, "0")}</span>
              {stopRole && <span className={`transit-stop-role ${stopRole}`} aria-label={stopRole === "boarding" ? (locale === "ko" ? "승차" : "Board") : (locale === "ko" ? "하차" : "Exit")}>{stopRole === "boarding" ? (locale === "ko" ? "승차" : "BOARD") : (locale === "ko" ? "하차" : "EXIT")}</span>}
              <span className="transit-stop-name">{transitStopDisplayName(stop, locale)}<small>{quality}{stop.sourceName ? ` · ${stop.sourceName}` : ""}{stop.sourceRevision ? ` · ${stop.sourceRevision}` : ""}</small></span>
            </li>
          })}</ol>
          {transitStops.some((stop) => stop.attribution || stop.license) && <small className="transit-stop-source">{transitStops.flatMap((stop) => [stop.attribution, stop.license]).filter((value, index, all): value is string => Boolean(value) && all.indexOf(value) === index).join(" · ")}</small>}
          {transitStops.filter((stop, index, all) => Boolean(stop.sourceUrl) && all.findIndex((candidate) => candidate.sourceUrl === stop.sourceUrl) === index).map((stop) => <a className="transit-stop-source-link" key={`${stop.id}:source`} href={stop.sourceUrl!} target="_blank" rel="noopener noreferrer">{stop.sourceName ?? (locale === "ko" ? "정류장 출처" : "Stop source")} ↗</a>)}
        </div>}
        {sourceStopsDiffer && <details className="segment-transit-stops segment-source-route-stops" data-testid="source-route-stop-order">
          <summary>{locale === "ko" ? `출처 경로 정류장 순서 · ${sourceRouteStops.length}` : `Source route stop order · ${sourceRouteStops.length}`}</summary>
          <p>{journeyFromStop && journeyToStop
            ? journeyStopRangeLabel!
            : transitStops.length > 0
              ? locale === "ko" ? "위 정류장 목록은 이 여정 구간의 정류장입니다. 출처 경로의 모든 정류장과의 일치는 확인되지 않아 전체 노드를 해당 구간 정류장으로 표시하지 않습니다." : "The stop list above belongs to this journey segment. Its stops are not matched to every node on this full source route."
              : sourceRouteHasMappedPoints
                ? locale === "ko" ? "출처 경로 전체의 정류장 순서입니다. 지도 점은 위치 참고이며, 이 여정 구간에서 실제로 이용하는 정류장은 확인되지 않았습니다." : "Full stop order for the source route. Mapped points are location references; which stops this journey segment uses is unconfirmed."
                : locale === "ko" ? "출처 경로 전체의 정류장 순서입니다. 정류장 지도 위치와 이 여정 구간에서 실제로 이용하는 정류장은 확인되지 않았습니다." : "Full stop order for the source route. Stop coordinates and which stops this journey segment uses are unconfirmed."}</p>
          <ol>{sourceRouteStops.map((orderedName, index) => {
            const stop = sourceRouteStopPoints.find((candidate) => candidate.sequence === index + 1)
            const name = stop ? transitStopDisplayName(stop, locale) : orderedName
            const hasMapPoint = Boolean(stop && stop.coordinateQuality !== "unknown" && stop.coordinate)
            const quality = stop && hasMapPoint
              ? `${locale === "ko" ? "위치 참고" : "reference point"}${stop.sourceName ? ` · ${stop.sourceName}` : ""}${stop.sourceRevision ? ` · ${stop.sourceRevision}` : ""}`
              : stop?.sourceName
                ? `${locale === "ko" ? "위치 미확인" : "map point unconfirmed"} · ${stop.sourceName}`
              : locale === "ko" ? "출처에서 지도 위치를 찾을 수 없음" : "map point unavailable in source"
            return <li key={`${index}:${orderedName}`} data-coordinate-quality={stop?.coordinateQuality ?? "unknown"}><span className="transit-stop-sequence-number">{String(index + 1).padStart(2, "0")}</span><span className="transit-stop-name">{name}<small>{quality}</small></span></li>
          })}</ol>
          {sourceRouteAttribution?.attribution && <small className="transit-stop-source">{sourceRouteAttribution.attribution}{sourceRouteAttribution.license ? ` · ${sourceRouteAttribution.license}` : ""}</small>}
          {sourceRouteStopPoints.filter((stop, index, all) => Boolean(stop.sourceUrl) && all.findIndex((candidate) => candidate.sourceUrl === stop.sourceUrl) === index).map((stop) => <a className="transit-stop-source-link" key={`${stop.id}:source`} href={stop.sourceUrl!} target="_blank" rel="noopener noreferrer">{stop.sourceName} ↗</a>)}
          <a className="transit-stop-source-link" href={segment.routeRelation!.sourceUrl} target="_blank" rel="noopener noreferrer">{locale === "ko" ? "출처 경로 열기" : "Open source route"} ↗</a>
        </details>}
        {segment.note.length > 160
          ? <details className="segment-note-details"><summary>{locale === "ko" ? "경로 안내 및 근거" : "Route guidance and evidence"}</summary><p>{segment.note}</p></details>
          : <p>{segment.note || t("noEvidence")}</p>}
        {segment.sourceUrl && <a href={segment.sourceUrl} target="_blank" rel="noopener noreferrer">{segment.sourceName ?? "Route source"} ↗</a>}
        {segment.geometrySourceUrl && <p className="geometry-source"><a href={segment.geometrySourceUrl} target="_blank" rel="noopener noreferrer">{segment.geometrySourceName ?? "Geometry source"} · {segment.geometrySourceModel ?? "route reference"} ↗</a>{geometrySourceMetrics(segment, locale)}</p>}
        {(segmentMode === "rail" || segmentMode === "metro") && <MlitRailReference originName={mlitStationEndpointName(segment.boardAt) ?? segmentFromPlace?.localName ?? segmentFromPlace?.name} destinationName={mlitStationEndpointName(segment.exitAt) ?? segmentToPlace?.localName ?? segmentToPlace?.name} endpointPairs={mlitRailSegmentEndpointNamePairs(segment, trip.places, leg.segments.length === 1 && activeDay ? resolveMlitRailRouteEndpointPlaces(activeDay, leg, trip.places) ?? undefined : undefined)} mode={segmentMode} locale={locale} onApply={(candidate) => onSaveMlitRailReference(dayId, leg.segments.length === 1 ? { kind: "leg", leg } : { kind: "segment", leg, segment }, candidate)} />}
        {segment.kind !== "wait" && segment.kind !== "buffer" && segment.geometryQuality !== "verified" && ["walk", "drive", "taxi", "bike", "unknown"].includes(segment.mode) && <details className="segment-route-reference" open={segmentLookup?.status === "loading" || segmentLookup?.status === "error"}>
          <summary>{segment.geometryQuality === "reference" ? locale === "ko" ? "경로 참조 다시 요청" : "Refresh route reference" : locale === "ko" ? "구간 경로 형태 추가" : "Add route geometry to this segment"}</summary>
          <RouteReferenceControls target={{ kind: "segment", leg, segment }} locale={locale} routeProviderEndpoint={routeProviderEndpoint} routeLookup={segmentLookup} busy={routeLookup?.status === "loading"} fromCoordinate={segmentFromPlace?.coordinate ?? null} toCoordinate={segmentToPlace?.coordinate ?? null} onRequestRouteReference={onRequestRouteReference} onOpenRouteSettings={onOpenRouteSettings} />
        </details>}
        {gtfsTransitRide && <TransitFeedImporter mode={segmentMode} date={visitDate} targetTime={segment.departure ?? (leg.segments.length === 1 ? routeTiming?.departure ?? null : null)} locale={locale} fromCoordinate={segmentFromPlace?.coordinate ?? null} toCoordinate={segmentToPlace?.coordinate ?? null} fromStopName={segment.boardAt} toStopName={segment.exitAt} onApply={(candidate, source) => onSaveGtfsRouteReference(dayId, leg.id, segment.id, candidate, source)} />}
      </section>
    })}
    {continuity && <p className="segment-continuity" data-testid="route-continuity-evidence">{continuity}</p>}
    {leg.reconnectRequired && <div className="route-warning"><CircleHelp size={15} /> {t("unknownRoute")}</div>}
    <p className="inspector-private">{trip.timezone} · {t("plannedOnly")}</p>
  </div>
}

function ModalShell({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") onClose() }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [onClose])
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}><section className="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title"><div className="dialog-head"><h2 id="dialog-title">{title}</h2><button className="icon-button" aria-label="Close dialog" onClick={onClose}><X size={17} /></button></div>{children}</section></div>
}
