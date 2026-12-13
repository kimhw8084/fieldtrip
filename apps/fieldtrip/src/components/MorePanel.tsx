import { Suspense, lazy, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react"
import { Check, ChevronDown, Download, Flag, Footprints, FolderPlus, MapPin, Moon, Pencil, Plus, Settings2, Sun, Trash2, Upload, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { HokkaidoExecutionReferencePreview } from "@/components/HokkaidoExecutionReferencePreview"
import { RouteSourcePreview } from "@/components/RouteSourcePreview"
import { parseRouteSourcePreview } from "@/domain/route-source-preview"
import { validateFamilySyncEndpoint, type FamilySyncCredentials } from "@/domain/family-sync"
import { label, type LabelKey, type Locale } from "@/domain/labels"
import { buildWalkRouteBatch } from "@/domain/route-batch"
import { automaticPlaceResolutionCandidate, automaticReferencePlaceResolutionCandidate, buildPlaceResolutionJobs, buildPlaceResolutionReferenceIndex, findPlaceResolutionCandidatesForQuery, isPlaceResolutionJobCurrent, isUnselectedLodgingPlace, placeResolutionCandidateIdentity, placeResolutionMatch, placeResolutionRevision, placeResolverSearchUrl, readPlaceResolutionCache, sortPlaceResolutionCandidates, writePlaceResolutionCache, type PlaceResolutionCandidate, type PlaceResolutionJob } from "@/domain/place-resolution"
import type { AppStore, ConditionalPlan, DayPlan, Trip } from "@/domain/model"
import type { OfflineMapPack } from "@/lib/database"

const familySyncEndpointStorageKey = "fieldtrip.family-sync-endpoint"
const placeResolverEndpointStorageKey = "fieldtrip.place-resolver-endpoint"
const HokkaidoMealResearch = lazy(() => import("@/components/HokkaidoMealResearch").then((module) => ({ default: module.HokkaidoMealResearch })))

function formatMapPackSize(sizeBytes: number) {
  if (sizeBytes < 1_048_576) return `${Math.max(1, Math.round(sizeBytes / 1024))} KiB`
  return `${(sizeBytes / 1_048_576).toFixed(1)} MiB`
}

function resolutionBiasesForTrip(trip: Trip): Map<string, [number, number]> {
  const scenario = trip.scenarios.find((item) => item.id === trip.activeScenarioId)
  const places = new Map(trip.places.map((place) => [place.id, place]))
  const result = new Map<string, [number, number]>()
  for (const unresolved of trip.places.filter((place) => !place.coordinate)) {
    const anchors: [number, number][] = []
    for (const day of scenario?.days ?? []) {
      for (let index = 0; index < day.activities.length; index += 1) {
        if (day.activities[index].placeId !== unresolved.id) continue
        for (const direction of [-1, 1]) {
          for (let distance = 1; distance <= Math.min(4, day.activities.length); distance += 1) {
            const neighbor = day.activities[index + direction * distance]
            if (!neighbor || neighbor.status === "skipped") continue
            const coordinate = neighbor.placeId ? places.get(neighbor.placeId)?.coordinate : null
            if (coordinate) { anchors.push(coordinate); break }
          }
        }
      }
    }
    const points = anchors
    if (points.length) result.set(unresolved.id, [points.reduce((sum, point) => sum + point[0], 0) / points.length, points.reduce((sum, point) => sum + point[1], 0) / points.length])
  }
  return result
}

type ImportedSourceFile = NonNullable<Trip["legacySource"]>["files"][number] & { bundleLabel?: string }
type PlaceResolutionSave = { placeId: string; expectedRevision: string; candidate: PlaceResolutionCandidate }
type PlaceResolutionReview = { key: string; requestId: number; job: PlaceResolutionJob; revisions: Record<string, string>; candidates: PlaceResolutionCandidate[] }
type PlaceResolutionBatch = { tripId: string; requestId: number; referenceRevision: string; results: PlaceResolutionReview[]; completed: number; total: number; jobsCount: number; automaticallyResolved: number; noCandidatePlaces: number; isRunning: boolean; staleCount: number; message: string }

function placeReferenceRevision(files: ImportedSourceFile[]): string {
  return files.filter((file) => file.file.toLowerCase().endsWith(".geojson") || file.mimeType === "application/geo+json")
    .map((file) => `${file.file}:${file.sha256}`).sort().join("\n")
}

function readableSourceText(file: ImportedSourceFile): string {
  if (file.mimeType === "application/pdf") return "PDF source document. Open the original PDF to review the pages."
  if (typeof file.payload !== "string") return JSON.stringify(file.payload, null, 2)
  if (!file.file.toLowerCase().endsWith(".html")) return file.payload
  const entities: Record<string, string> = { "&nbsp;": " ", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'" }
  return file.payload
    .replace(/<(script|style|noscript|iframe)[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<br\s*\/?\s*>/gi, "\n")
    .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article|header|footer|table|ul|ol|blockquote|main|aside|nav)\s*>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(nbsp|amp|lt|gt|quot);|&#39;/gi, (entity) => entities[entity.toLowerCase()] ?? entity)
    .replace(/[ \t]+/g, " ")
    .replace(/[ \t]*\n[ \t]*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

function sourceContainsQuery(file: ImportedSourceFile, query: string): boolean {
  if (file.file.toLocaleLowerCase().includes(query) || file.bundleLabel?.toLocaleLowerCase().includes(query)) return true
  if (file.mimeType === "application/pdf") return false
  if (typeof file.payload === "string") return file.payload.toLocaleLowerCase().includes(query)

  const pending: unknown[] = [file.payload]
  const visited = new WeakSet<object>()
  while (pending.length) {
    const value = pending.pop()
    if (typeof value === "string") {
      if (value.toLocaleLowerCase().includes(query)) return true
      continue
    }
    if (typeof value === "number" || typeof value === "boolean") {
      if (String(value).includes(query)) return true
      continue
    }
    if (!value || typeof value !== "object" || visited.has(value)) continue
    visited.add(value)
    for (const [key, child] of Object.entries(value)) {
      if (key.toLocaleLowerCase().includes(query)) return true
      pending.push(child)
    }
  }
  return false
}

function ImportedSourceLibrary({ files, locale }: { files: ImportedSourceFile[]; locale: Locale }) {
  const [query, setQuery] = useState("")
  const [openFile, setOpenFile] = useState<string | null>(null)
  const visibleDocuments = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase()
    return normalized ? files.filter((file) => sourceContainsQuery(file, normalized)) : files
  }, [files, query])
  if (!files.length) return null
  return <section className="tool-section package-section source-library" aria-label={locale === "ko" ? "가져온 원본 자료" : "Imported source material"}>
    <div className="source-library-heading"><h3>{locale === "ko" ? "가져온 원본 자료" : "Imported source material"}</h3><span>{files.length} {locale === "ko" ? "개 파일" : "files"}</span></div>
    <p>{locale === "ko" ? "이 자료는 이 기기에 보관되며 백업에 포함됩니다." : "Stored on this device and included in your trip backup."}</p>
    <label className="source-search">{locale === "ko" ? "원본 자료 검색" : "Search source material"}<input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={locale === "ko" ? "장소, 운행, 메모 검색" : "Find a place, route, or note"} /></label>
    <Suspense fallback={<p className="form-note" role="status">{locale === "ko" ? "식사 조사 불러오는 중…" : "Loading meal research…"}</p>}>
      <HokkaidoMealResearch files={files} locale={locale} query={query} />
    </Suspense>
    <div className="source-file-list">
      {visibleDocuments.map((file) => {
        const fileKey = `${file.bundleLabel ?? "trip-source"}:${file.file}`
        const isOpen = openFile === fileKey
        const kind = file.file.split(".").at(-1)?.toUpperCase() ?? "FILE"
        const isPdf = file.mimeType === "application/pdf" && typeof file.payload === "string"
        const pdfPayload = isPdf ? file.payload as string : null
        const text = isOpen ? readableSourceText(file) : null
        const routePreview = isOpen && file.file.toLowerCase().endsWith("routes.json") ? parseRouteSourcePreview(file.payload) : null
        const executionReference = isOpen && text !== null && /(?:booking_action71|route_query_queue71|route_endpoints69)\.csv$/i.test(file.file)
        const sizeBytes = text === null ? null : pdfPayload ? Math.floor(pdfPayload.length * 3 / 4) : new TextEncoder().encode(text).length
        return <article className="source-file" key={file.file}>
          <button type="button" className="source-file-toggle" aria-expanded={isOpen} onClick={() => setOpenFile(isOpen ? null : fileKey)}>
            <span><strong>{file.file}</strong><small title={file.bundleLabel}>{[kind, sizeBytes === null ? "" : `${Math.ceil(sizeBytes / 1024)} KB`, file.bundleLabel].filter(Boolean).join(" · ")}</small></span><ChevronDown size={15} aria-hidden="true" />
          </button>
          {isOpen && text !== null && <div className="source-file-content">{pdfPayload && <a href={`data:application/pdf;base64,${pdfPayload}`} target="_blank" rel="noopener noreferrer">{locale === "ko" ? "원본 PDF 열기 ↗" : "Open original PDF ↗"}</a>}{executionReference ? <HokkaidoExecutionReferencePreview fileName={file.file} rawText={text} locale={locale} query={query} /> : routePreview ? <RouteSourcePreview preview={routePreview} rawText={text} locale={locale} query={query} /> : <pre>{text}</pre>}<small>SHA-256 · {file.sha256}</small></div>}
        </article>
      })}
      {!visibleDocuments.length && <p className="source-empty">{locale === "ko" ? "일치하는 원본 자료가 없습니다." : "No source files match this search."}</p>}
    </div>
  </section>
}

export function MorePanel({ trip, store, locale, day, offlineMapPack, damagedOfflineMapPack, mapPackStatus, isInstallingMapPack, isFamilySyncing, onFamilySync, onInstallMapPack, onRemoveMapPack, onNew, onDuplicate, onArchive, onRenameTrip, onExport, onExportEncrypted, onImport, onImportLocalRouteReferences, onAddSourceFile, onPrint, onTheme, theme, routeProviderEndpoint, autoRefreshWalkRoutes, onSetAutoRefreshWalkRoutes, onBuildWalkingRoutes, onSavePlaceResolutions, onSaveRouteProviderEndpoint, onExploreAlternative, onClearToast, onReady }: { trip: Trip; store: AppStore; locale: Locale; day: DayPlan | null; offlineMapPack: OfflineMapPack | null; damagedOfflineMapPack: OfflineMapPack | null; mapPackStatus: string; isInstallingMapPack: boolean; isFamilySyncing: boolean; onFamilySync: (credentials: FamilySyncCredentials) => Promise<string>; onInstallMapPack: (event: FormEvent<HTMLFormElement>) => void; onRemoveMapPack: () => void; onNew: () => void; onDuplicate: () => void; onArchive: () => void; onRenameTrip: (name: string) => void; onExport: () => void; onExportEncrypted: (passphrase: string) => void; onImport: () => void; onImportLocalRouteReferences: (file: File) => Promise<string>; onAddSourceFile: () => void; onPrint: () => void; onTheme: (theme: "light" | "dark" | "system") => void; theme: "light" | "dark" | "system"; routeProviderEndpoint: string; autoRefreshWalkRoutes: boolean; onSetAutoRefreshWalkRoutes: (enabled: boolean) => void; onBuildWalkingRoutes: (dayId: string | null) => Promise<string>; onSavePlaceResolutions: (tripId: string, selections: PlaceResolutionSave[]) => string[]; onSaveRouteProviderEndpoint: (endpoint: string) => string | null; onExploreAlternative: (plan: ConditionalPlan) => void; onClearToast: () => void; onReady: (ready: boolean) => void }) {
  useEffect(() => onReady(true), [onReady])
  const t = (key: LabelKey) => label(locale, key)
  const [routeEndpointInput, setRouteEndpointInput] = useState(routeProviderEndpoint)
  const [routeEndpointError, setRouteEndpointError] = useState("")
  const [placeResolverEndpoint, setPlaceResolverEndpoint] = useState(() => {
    try { return window.localStorage.getItem(placeResolverEndpointStorageKey) ?? "" }
    catch { return "" }
  })
  const [placeResolverEndpointInput, setPlaceResolverEndpointInput] = useState(placeResolverEndpoint)
  const [placeResolverError, setPlaceResolverError] = useState("")
  const [allowExternalPlaceLookup, setAllowExternalPlaceLookup] = useState(false)
  const [resolutionBatch, setResolutionBatch] = useState<PlaceResolutionBatch | null>(null)
  const resolutionSequence = useRef(0)
  const resolutionController = useRef<AbortController | null>(null)
  const [isBuildingRoutes, setIsBuildingRoutes] = useState(false)
  const [routeBatchStatus, setRouteBatchStatus] = useState("")
  const [localRouteReferenceStatus, setLocalRouteReferenceStatus] = useState("")
  const [isImportingLocalRouteReferences, setIsImportingLocalRouteReferences] = useState(false)
  const localRouteReferenceInput = useRef<HTMLInputElement>(null)
  const [backupPassphraseError, setBackupPassphraseError] = useState("")
  const [isRenamingTrip, setIsRenamingTrip] = useState(false)
  const [tripNameDraft, setTripNameDraft] = useState(trip.name)
  const [tripRenameError, setTripRenameError] = useState("")
  const [familySyncEndpoint, setFamilySyncEndpoint] = useState(() => {
    try { return window.localStorage.getItem(familySyncEndpointStorageKey) ?? "" }
    catch { return "" }
  })
  const [familySyncError, setFamilySyncError] = useState("")
  const [familySyncMessage, setFamilySyncMessage] = useState("")
  const activeScenario = trip.scenarios.find((scenario) => scenario.id === trip.activeScenarioId)
  const selectedPlaceIds = new Set((activeScenario?.days ?? []).flatMap((scenarioDay) => scenarioDay.activities
    .filter((activity) => activity.status !== "skipped" && activity.placeId)
    .map((activity) => activity.placeId!)))
  const pendingUnselectedLodgingPlaces = trip.places.filter((place) => !place.coordinate && isUnselectedLodgingPlace(place) && !selectedPlaceIds.has(place.id))
  const unresolvedPlaces = trip.places.filter((place) => !place.coordinate && (!isUnselectedLodgingPlace(place) || selectedPlaceIds.has(place.id)))
  const placeReferenceFiles = useMemo(() => [
    ...(trip.legacySource?.files ?? []),
    ...(trip.sourceBundles ?? []).flatMap((bundle) => bundle.files.map((file) => ({ ...file, bundleLabel: bundle.label }))),
  ], [trip.legacySource, trip.sourceBundles])
  const localReferenceCandidateIndex = useMemo(
    () => buildPlaceResolutionReferenceIndex(placeReferenceFiles, trip.places),
    [placeReferenceFiles, trip.places],
  )
  const referenceRevision = placeReferenceRevision(placeReferenceFiles)
  const localReferencePlaceCount = unresolvedPlaces.filter((place) => localReferenceCandidateIndex.has(place.id)).length
  const placeRevisionMap = new Map(trip.places.map((place) => [place.id, placeResolutionRevision(place)]))
  const resolutionBiasMap = resolutionBiasesForTrip(trip)
  const placeRevisionContext = useRef({ tripId: trip.id, revisions: placeRevisionMap, biases: resolutionBiasMap, endpoint: placeResolverEndpoint, referenceRevision })
  placeRevisionContext.current = { tripId: trip.id, revisions: placeRevisionMap, biases: resolutionBiasMap, endpoint: placeResolverEndpoint, referenceRevision }
  useEffect(() => () => {
    resolutionSequence.current += 1
    resolutionController.current?.abort()
  }, [trip.id])
  const walkRoutePlan = day ? buildWalkRouteBatch(day, trip.places, Number.MAX_SAFE_INTEGER) : null
  const tripWalkRoutePlans = (activeScenario?.days ?? []).map((scenarioDay) => buildWalkRouteBatch(scenarioDay, trip.places, Number.MAX_SAFE_INTEGER))
  const tripWalkRoutesReady = tripWalkRoutePlans.reduce((total, plan) => total + plan.eligible.length, 0)
  const tripWalkRoutesBlocked = tripWalkRoutePlans.reduce((total, plan) => total + plan.blocked.filter((item) => item.reason !== "needs_review").length, 0)
  const tripWalkRoutesNeedReview = tripWalkRoutePlans.reduce((total, plan) => total + plan.blocked.filter((item) => item.reason === "needs_review").length, 0)
  const walkRoutesNeedCoordinates = walkRoutePlan?.blocked.filter((item) => item.reason !== "needs_review").length ?? 0
  const walkRoutesNeedReview = walkRoutePlan?.blocked.filter((item) => item.reason === "needs_review").length ?? 0
  const currentResolutionBatch = resolutionBatch?.tripId === trip.id && resolutionBatch.referenceRevision === referenceRevision ? resolutionBatch : null
  let localPlaceResolver = false
  try { localPlaceResolver = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(placeResolverEndpoint).hostname) } catch { /* no resolver is configured */ }
  let publicNominatim = false
  try { publicNominatim = new URL(placeResolverEndpoint).hostname === "nominatim.openstreetmap.org" } catch { /* no resolver is configured */ }
  const saveRouteEndpoint = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const error = onSaveRouteProviderEndpoint(routeEndpointInput)
    setRouteEndpointError(error ?? "")
    if (!error) setRouteEndpointInput(routeEndpointInput.trim())
  }
  const selectRoutePreset = (endpoint: string) => {
    const error = onSaveRouteProviderEndpoint(endpoint)
    setRouteEndpointError(error ?? "")
    if (!error) setRouteEndpointInput(endpoint)
  }
  const savePlaceResolver = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    try {
      const validated = new URL(placeResolverSearchUrl(placeResolverEndpointInput, "Fieldtrip endpoint check", locale))
      const endpoint = `${validated.origin}${validated.pathname.replace(/\/search$/, "")}`
      window.localStorage.setItem(placeResolverEndpointStorageKey, endpoint)
      setPlaceResolverEndpoint(endpoint)
      setPlaceResolverEndpointInput(endpoint)
      setPlaceResolverError("")
      setResolutionBatch(null)
    } catch (error) {
      setPlaceResolverError(error instanceof Error ? error.message : "Enter a valid HTTPS place resolver URL.")
    }
  }
  const saveResolverPreset = (endpoint: string) => {
    try {
      const validated = new URL(placeResolverSearchUrl(endpoint, "Fieldtrip endpoint check", locale))
      const normalized = `${validated.origin}${validated.pathname.replace(/\/search$/, "")}`
      window.localStorage.setItem(placeResolverEndpointStorageKey, normalized)
      setPlaceResolverEndpoint(normalized)
      setPlaceResolverEndpointInput(normalized)
      setPlaceResolverError("")
      setAllowExternalPlaceLookup(false)
      setResolutionBatch(null)
      setPlaceResolverError("")
    } catch (error) {
      setPlaceResolverError(error instanceof Error ? error.message : "Place resolver could not be selected.")
    }
  }
  const searchAllTripPlaces = async () => {
    if (!unresolvedPlaces.length || (!placeResolverEndpoint && !localReferencePlaceCount)) return
    onClearToast()
    let localProvider = false
    try { localProvider = ["localhost", "127.0.0.1", "[::1]"].includes(new URL(placeResolverEndpoint).hostname) } catch { /* endpoint validation reports the input */ }
    const externalLookupAllowed = Boolean(placeResolverEndpoint) && (localProvider || allowExternalPlaceLookup)
    const consentRequired = Boolean(placeResolverEndpoint) && !localProvider && !allowExternalPlaceLookup
    resolutionController.current?.abort()
    const requestId = ++resolutionSequence.current
    const controller = new AbortController()
    resolutionController.current = controller
    const requestedTripId = trip.id
    const expectedRevisions = new Map(unresolvedPlaces.map((place) => [place.id, placeResolutionRevision(place)]))
    const geographicBiases = resolutionBiasesForTrip(trip)
    const jobs = buildPlaceResolutionJobs(unresolvedPlaces, geographicBiases)
    const total = jobs.length + (externalLookupAllowed ? jobs.reduce((count, job) => count + job.queries.length, 0) : 0)
    setResolutionBatch({ tripId: requestedTripId, requestId, referenceRevision, results: [], completed: 0, total, jobsCount: jobs.length, automaticallyResolved: 0, noCandidatePlaces: 0, isRunning: true, staleCount: 0, message: consentRequired ? locale === "ko" ? "첨부된 로컬 좌표만 확인했습니다. 외부 검색은 장소 이름 전송 동의 후 사용할 수 있습니다." : "Checking attached local points only. External search needs your consent to send place names." : "" })
    const currentRequest = () => {
      const context = placeRevisionContext.current
      return resolutionSequence.current === requestId
        && context.tripId === requestedTripId
        && context.endpoint === placeResolverEndpoint
        && context.referenceRevision === referenceRevision
    }
    const currentJob = (job: PlaceResolutionJob) => isPlaceResolutionJobCurrent(
      job,
      expectedRevisions,
      placeRevisionContext.current.revisions,
      placeRevisionContext.current.biases,
    )
    let completed = 0
    let staleCount = 0
    let noCandidatePlaces = 0
    let lastNetworkRequestAt = 0
    const automaticSelections: PlaceResolutionSave[] = []
    const automaticReviews: PlaceResolutionReview[] = []
    for (const job of jobs) {
      if (!currentRequest() || controller.signal.aborted) break
      if (!currentJob(job)) { staleCount += 1; continue }
      const candidatesById = new Map<string, PlaceResolutionCandidate>()
      for (const placeId of job.placeIds) {
        for (const candidate of localReferenceCandidateIndex.get(placeId) ?? []) candidatesById.set(placeResolutionCandidateIdentity(candidate), candidate)
      }
      completed += 1
      if (currentRequest()) setResolutionBatch((current) => current?.requestId === requestId ? { ...current, completed } : current)
      for (const query of externalLookupAllowed ? job.queries : []) {
        if (!currentRequest() || controller.signal.aborted || !currentJob(job)) break
        try {
          let candidates = readPlaceResolutionCache(window.localStorage, placeResolverEndpoint, query, locale, job.geographicBias)?.candidates ?? null
          if (candidates === null) {
            if (!localProvider && lastNetworkRequestAt) {
              const wait = Math.max(0, 1100 - (Date.now() - lastNetworkRequestAt))
              if (wait) await new Promise<void>((resolve) => window.setTimeout(resolve, wait))
            }
            if (!currentRequest() || controller.signal.aborted || !currentJob(job)) break
            candidates = await findPlaceResolutionCandidatesForQuery(placeResolverEndpoint, query, locale, fetch, { geographicBias: job.geographicBias, signal: controller.signal })
            if (!currentRequest() || controller.signal.aborted || !currentJob(job)) break
            if (!localProvider) lastNetworkRequestAt = Date.now()
            writePlaceResolutionCache(window.localStorage, placeResolverEndpoint, query, locale, candidates, job.geographicBias)
          }
          for (const candidate of candidates) candidatesById.set(placeResolutionCandidateIdentity(candidate), candidate)
        } catch (error) {
          if (controller.signal.aborted || !currentRequest()) break
          setResolutionBatch((current) => current?.requestId === requestId
            ? { ...current, message: error instanceof Error ? error.message : "A place lookup failed. No trip coordinates were changed." }
            : current)
        } finally {
          completed += 1
          if (currentRequest()) setResolutionBatch((current) => current?.requestId === requestId ? { ...current, completed } : current)
        }
      }
      if (!currentRequest() || controller.signal.aborted) break
      if (!currentJob(job)) { staleCount += 1; continue }
      const revisions = Object.fromEntries(job.placeIds.map((placeId) => [placeId, expectedRevisions.get(placeId) ?? ""]))
      const stillCurrent = job.placeIds.every((placeId) => placeRevisionContext.current.revisions.get(placeId) === revisions[placeId])
      if (!stillCurrent) {
        staleCount += 1
        continue
      }
      const candidates = sortPlaceResolutionCandidates(job, [...candidatesById.values()]).slice(0, 8)
      if (!candidates.length) {
        noCandidatePlaces += job.placeIds.length
        setResolutionBatch((current) => current?.requestId === requestId ? { ...current, noCandidatePlaces } : current)
        continue
      }
      const automaticCandidate = automaticPlaceResolutionCandidate(job, candidates) ?? automaticReferencePlaceResolutionCandidate(job, candidates)
      if (automaticCandidate) {
        const eligiblePlaceIds = job.placeIds.filter((placeId) => placeRevisionContext.current.revisions.get(placeId) === revisions[placeId])
        for (const placeId of eligiblePlaceIds) automaticSelections.push({ placeId, expectedRevision: revisions[placeId], candidate: automaticCandidate })
        automaticReviews.push({ key: job.key, requestId, job: { ...job, placeIds: eligiblePlaceIds }, revisions, candidates })
        continue
      }
      setResolutionBatch((current) => current?.requestId === requestId
        ? { ...current, results: [...current.results, { key: job.key, requestId, job, revisions, candidates }], staleCount }
        : current)
    }
    if (currentRequest() && !controller.signal.aborted) {
      const savedPlaceIds = new Set(onSavePlaceResolutions(requestedTripId, automaticSelections))
      const failedAutomaticPlaceIds = new Set(automaticSelections.filter((item) => !savedPlaceIds.has(item.placeId)).map((item) => item.placeId))
      setResolutionBatch((current) => {
        if (current?.requestId !== requestId) return current
        const results = [...current.results]
        for (const review of automaticReviews) {
          const unresolvedIds = review.job.placeIds.filter((placeId) => failedAutomaticPlaceIds.has(placeId))
          if (!unresolvedIds.length) continue
          const existing = results.find((item) => item.key === review.key)
          if (existing) existing.job = { ...existing.job, placeIds: [...new Set([...existing.job.placeIds, ...unresolvedIds])] }
          else results.push({ ...review, job: { ...review.job, placeIds: unresolvedIds } })
        }
        return {
          ...current,
          results,
          automaticallyResolved: current.automaticallyResolved + savedPlaceIds.size,
          noCandidatePlaces,
          isRunning: false,
          staleCount: staleCount + failedAutomaticPlaceIds.size,
          message: failedAutomaticPlaceIds.size ? (locale === "ko" ? "일부 자동 후보는 장소 변경 후 결과가 바뀌어 검토 대기열로 이동했습니다." : "Some automatic matches changed during search and were moved to the review queue.") : "",
        }
      })
    } else if (currentRequest()) {
      setResolutionBatch((current) => current?.requestId === requestId
        ? { ...current, isRunning: false, staleCount, message: locale === "ko" ? "검색을 취소했습니다." : "Search canceled." }
        : current)
    }
  }
  const cancelPlaceResolution = () => {
    resolutionController.current?.abort()
    resolutionSequence.current += 1
    setResolutionBatch((current) => current ? { ...current, isRunning: false, message: locale === "ko" ? "검색을 취소했습니다." : "Search canceled." } : current)
  }
  const chooseResolutionCandidate = (review: PlaceResolutionReview, candidate: PlaceResolutionCandidate) => {
    const context = placeRevisionContext.current
    const batch = currentResolutionBatch
    if (!batch || context.tripId !== trip.id || batch.referenceRevision !== context.referenceRevision || review.requestId !== batch.requestId || review.requestId !== resolutionSequence.current
      || !isPlaceResolutionJobCurrent(review.job, new Map(Object.entries(review.revisions)), context.revisions, context.biases)) {
      setResolutionBatch((current) => current ? { ...current, message: locale === "ko" ? "장소가 검색 후 바뀌었습니다. 결과를 버렸습니다." : "The place changed after search. Its result was discarded." } : current)
      return
    }
    let applied = 0
    const savedIds = onSavePlaceResolutions(trip.id, review.job.placeIds.map((placeId) => ({ placeId, expectedRevision: review.revisions[placeId], candidate })))
    applied = savedIds.length
    if (!applied) {
      setResolutionBatch((current) => current ? { ...current, message: locale === "ko" ? "저장하지 못했습니다. 장소 또는 여행이 검색 후 바뀌었습니다." : "The match was not saved because the trip or place changed after search." } : current)
      return
    }
    const savedIdSet = new Set(savedIds)
    setResolutionBatch((current) => current?.requestId === batch.requestId ? {
      ...current,
      results: current.results.flatMap((item) => item.key !== review.key ? [item] : item.job.placeIds.filter((id) => !savedIdSet.has(id)).length ? [{ ...item, job: { ...item.job, placeIds: item.job.placeIds.filter((id) => !savedIdSet.has(id)) } }] : []),
      message: locale === "ko" ? `${applied}개 좌표 후보를 미확인 대표점으로 저장했습니다.` : `Saved ${applied} unverified representative point${applied === 1 ? "" : "s"}.`,
    } : current)
  }
  const buildWalkingRoutes = async (dayId: string | null) => {
    setIsBuildingRoutes(true)
    setRouteBatchStatus("")
    try { setRouteBatchStatus(await onBuildWalkingRoutes(dayId)) }
    catch (error) { setRouteBatchStatus(error instanceof Error ? error.message : "Walking route batch failed.") }
    finally { setIsBuildingRoutes(false) }
  }
  const submitEncryptedBackup = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const passphrase = String(form.get("passphrase") ?? "")
    const confirmation = String(form.get("confirmation") ?? "")
    if (passphrase !== confirmation) { setBackupPassphraseError(locale === "ko" ? "암호문이 서로 다릅니다." : "Passphrases do not match."); return }
    setBackupPassphraseError("")
    onExportEncrypted(passphrase)
    event.currentTarget.reset()
  }
  const submitTripRename = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const name = tripNameDraft.trim()
    if (!name || name.length > 240) {
      setTripRenameError(locale === "ko" ? "여행 이름은 1~240자여야 합니다." : "Use a trip name between 1 and 240 characters.")
      return
    }
    onRenameTrip(name)
    setTripNameDraft(name)
    setTripRenameError("")
    setIsRenamingTrip(false)
  }
  const submitFamilySync = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    const values = new FormData(form)
    const credentials: FamilySyncCredentials = {
      endpoint: String(values.get("familyEndpoint") ?? ""),
      username: String(values.get("familyUsername") ?? ""),
      password: String(values.get("familyPassword") ?? ""),
      passphrase: String(values.get("familyPassphrase") ?? ""),
    }
    setFamilySyncError("")
    setFamilySyncMessage("")
    try {
      const endpoint = validateFamilySyncEndpoint(credentials.endpoint)
      try { window.localStorage.setItem(familySyncEndpointStorageKey, endpoint) }
      catch { throw new Error("This browser could not save the local family file URL. Allow local storage, then retry.") }
      setFamilySyncEndpoint(endpoint)
      const message = await onFamilySync({ ...credentials, endpoint })
      setFamilySyncMessage(message)
    } catch (error) {
      setFamilySyncError(error instanceof Error ? error.message : "Family sync could not be completed.")
    } finally {
      const password = form.elements.namedItem("familyPassword")
      const passphrase = form.elements.namedItem("familyPassphrase")
      if (password instanceof HTMLInputElement) password.value = ""
      if (passphrase instanceof HTMLInputElement) passphrase.value = ""
    }
  }
  const importLocalRouteReferences = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0]
    if (!file) return
    const input = event.currentTarget
    setIsImportingLocalRouteReferences(true)
    setLocalRouteReferenceStatus("")
    try {
      setLocalRouteReferenceStatus(await onImportLocalRouteReferences(file))
    } catch (error) {
      setLocalRouteReferenceStatus(error instanceof Error ? error.message : "Route references could not be imported.")
    } finally {
      input.value = ""
      setIsImportingLocalRouteReferences(false)
    }
  }
  return <div className="special-panel more-panel"><div className="eyebrow">{t("more").toUpperCase()}</div><h2>{locale === "ko" ? "여행 설정 및 데이터" : "Trip tools & data"}</h2><p>{t("future")}</p>
    <section className="tool-section"><h3>{t("library")}</h3><div className="tool-row"><span>{store.trips.filter((item) => !item.archived).length} trips</span><Button size="sm" onClick={onNew}><Plus size={14} /> {t("newTrip")}</Button></div><div className="tool-actions"><Button variant="outline" onClick={onDuplicate}>{t("duplicate")}</Button><Button variant="outline" onClick={onArchive}><Trash2 size={14} /> {t("archive")}</Button></div></section>
    <section className="tool-section"><h3>{t("theme")}</h3><div className="theme-options">{(["system", "light", "dark"] as const).map((value) => <button key={value} type="button" className={theme === value ? "selected" : ""} onClick={() => onTheme(value)}>{value === "system" ? <Settings2 size={14} /> : value === "light" ? <Sun size={14} /> : <Moon size={14} />}{value}</button>)}</div></section>
    <section className="tool-section"><h3>{locale === "ko" ? "백업 및 출력" : "Backup & print"}</h3><div className="tool-actions"><Button variant="outline" onClick={onExport}><Download size={14} /> {t("export")}</Button><Button variant="outline" onClick={onImport}><Upload size={14} /> {t("import")}</Button><Button variant="outline" onClick={onPrint}>{t("print")}</Button></div><p className="form-note">{locale === "ko" ? "검증된 JSON 백업은 10MB, 암호화 백업은 15MB, 지원되는 여행 패키지 ZIP은 100MB까지 가져올 수 있습니다. 오류가 나면 기존 여행을 유지합니다." : "Import a validated JSON backup up to 10 MB, an encrypted backup up to 15 MB, or a supported trip package ZIP up to 100 MB. Rejected files leave existing trips intact."}</p>
      <form className="modal-form encrypted-backup-form" onSubmit={submitEncryptedBackup}>
        <label>{locale === "ko" ? "암호화된 백업 암호문 (12자 이상)" : "Encrypted backup passphrase (12+ characters)"}<input name="passphrase" type="password" required minLength={12} autoComplete="new-password" /></label>
        <label>{locale === "ko" ? "암호문 확인" : "Confirm passphrase"}<input name="confirmation" type="password" required minLength={12} autoComplete="new-password" /></label>
        {backupPassphraseError && <p className="form-error" role="alert">{backupPassphraseError}</p>}
        <Button type="submit" variant="outline"><Download size={14} /> {locale === "ko" ? "암호화 백업 내보내기" : "Export encrypted backup"}</Button>
      </form>
      <p className="form-note">{locale === "ko" ? "암호문은 이 기기에서 생성됩니다. 암호문은 서버로 전송되지 않습니다. 암호문을 잊으면 백업을 열 수 없습니다." : "Encryption happens on this device; the passphrase is never sent. Keep the passphrase separate: it cannot be recovered if lost."}</p>
    </section>
    <section className="tool-section family-sync-section"><h3>{locale === "ko" ? "암호화 가족 동기화" : "Encrypted family sync"}</h3>
      <p>{locale === "ko" ? "이 브라우저의 여행 자료실을 가족이 관리하는 WebDAV 파일과 동기화합니다. 각 기기에서 같은 파일 URL과 암호문을 사용하세요." : "Sync this browser’s trip library with a family-owned WebDAV file. Use the same file URL and passphrase on each device."}</p>
      <form className="route-provider-form family-sync-form" onSubmit={(event) => void submitFamilySync(event)}>
        <label>{locale === "ko" ? "공유 파일 URL" : "Shared file URL"}<input name="familyEndpoint" type="url" inputMode="url" autoComplete="url" required placeholder="https://files.example/family/fieldtrip.enc.json" value={familySyncEndpoint} onChange={(event) => setFamilySyncEndpoint(event.target.value)} /></label>
        <details className="family-sync-details">
          <summary>{locale === "ko" ? "WebDAV 로그인 (선택 사항)" : "WebDAV credentials (optional)"}</summary>
          <div className="family-sync-fields">
            <label>{locale === "ko" ? "사용자 이름" : "Username"}<input name="familyUsername" type="text" autoComplete="username" /></label>
            <label>{locale === "ko" ? "암호 · 저장하지 않음" : "Password · not saved"}<input name="familyPassword" type="password" autoComplete="current-password" /></label>
          </div>
        </details>
        <label>{locale === "ko" ? "가족 암호문 (16자 이상)" : "Family passphrase (16+ characters)"}<input name="familyPassphrase" type="password" autoComplete="new-password" required minLength={16} /></label>
        <p className="form-note">{locale === "ko" ? "암호화는 이 기기에서 진행됩니다. 암호문만 업로드하며 암호문과 로그인 정보는 저장하지 않습니다." : "Encrypted on this device. Only ciphertext is uploaded; Fieldtrip does not save the passphrase or WebDAV password."}</p>
        <details className="family-sync-details">
          <summary>{locale === "ko" ? "서버 요구 사항 및 충돌 처리" : "Server requirements & conflicts"}</summary>
          <p>{locale === "ko" ? "HTTPS endpoint를 사용하세요 (HTTP는 localhost만 허용). 서버는 암호문과 선택한 WebDAV 로그인만 받습니다. 브라우저 CORS GET/PUT, 강한 ETag 노출, 조건부 저장을 허용해야 합니다. 서로 다른 여행의 편집은 합치며, 같은 여행을 양쪽에서 수정하면 변경을 덮어쓰지 않고 동기화를 멈춥니다." : "Use HTTPS (HTTP is allowed only for localhost). The server receives ciphertext and any WebDAV login, never the passphrase. It must allow browser CORS GET/PUT, expose a strong ETag, and support conditional writes. Edits to separate trips combine; if both devices change the same trip, Fieldtrip stops without overwriting either copy."}</p>
        </details>
        {familySyncError && <p className="form-error" role="alert">{familySyncError}</p>}
        {familySyncMessage && <p className="form-note" role="status">{familySyncMessage}</p>}
        <Button type="submit" disabled={isFamilySyncing}>{isFamilySyncing ? (locale === "ko" ? "동기화 중…" : "Syncing…") : locale === "ko" ? "가족 여행 동기화" : "Sync family trips"}</Button>
      </form>
    </section>
    <section className="tool-section" data-testid="offline-map-section"><h3>{locale === "ko" ? "오프라인 및 지도" : "Offline & maps"}</h3>
      {offlineMapPack ? <>
        <p>{offlineMapPack.originalName} · {formatMapPackSize(offlineMapPack.sizeBytes)} · {offlineMapPack.tileType} · {offlineMapPack.minZoom}–{offlineMapPack.maxZoom} zoom</p>
        <p>{offlineMapPack.attribution.replaceAll("&amp;", "&").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#39;", "'")}</p>
        <p>SHA-256 · {offlineMapPack.sha256}</p>
        <p><a href={offlineMapPack.licenseUrl} target="_blank" rel="noopener noreferrer">License or provider terms ↗</a></p>
        <span className="evidence-pill">{locale === "ko" ? "이 기기에 저장된 오프라인 지도" : "Offline map stored on this device"}</span>
        <div className="tool-actions"><Button variant="outline" onClick={onRemoveMapPack}>{locale === "ko" ? "팩 제거" : "Remove map pack"}</Button></div>
      </> : <>
        {damagedOfflineMapPack && <div className="map-pack-warning" role="alert" data-testid="offline-map-recovery-details"><strong>{locale === "ko" ? "오프라인 지도를 복구해야 합니다" : "Offline map needs repair"}</strong><span>{damagedOfflineMapPack.originalName} · {formatMapPackSize(damagedOfflineMapPack.sizeBytes)}</span><p>{mapPackStatus || (locale === "ko" ? "지도 데이터를 확인할 수 없습니다. 여행 일정은 그대로 보존됩니다." : "The saved map data could not be verified. Your itinerary is intact.")}</p><Button size="sm" variant="outline" onClick={onRemoveMapPack}>{locale === "ko" ? "손상된 지도 제거" : "Remove damaged map"}</Button></div>}
        <p>{locale === "ko" ? "PMTiles 형식의 허가된 지역 팩을 기기에 직접 설치할 수 있습니다. 지도 파일은 업로드되지 않습니다." : "Install a PMTiles regional pack that permits offline use. The file stays on this device and is never uploaded."}</p>
        <form className="modal-form map-pack-form" onSubmit={onInstallMapPack}>
          <label>{locale === "ko" ? "PMTiles 파일 (최대 300 MiB)" : "PMTiles file (up to 300 MiB)"}<input type="file" name="mapPack" accept=".pmtiles,application/vnd.pmtiles" required /></label>
          <label>{locale === "ko" ? "지도 출처 표시 (일반 텍스트)" : "Map attribution (plain text)"}<input name="attribution" required maxLength={500} placeholder="© OpenStreetMap contributors" /></label>
          <label>{locale === "ko" ? "라이선스 또는 제공자 약관" : "License or provider terms"}<input name="licenseUrl" type="url" required placeholder="https://…" /></label>
          <label className="check-field"><input type="checkbox" name="licensed" required />{locale === "ko" ? "오프라인 저장 및 사용 권한이 있는 팩임을 확인합니다." : "I have permission to store and use this pack offline."}</label>
          <p className="form-note">{locale === "ko" ? "PMTiles 파일은 IndexedDB에 저장되며 SHA-256·중심 타일을 확인합니다. 벡터 팩은 Protomaps earth/water/roads 레이어가 필요합니다." : "The file is saved in IndexedDB and checked by SHA-256 and a readable center tile. Vector packs need Protomaps earth/water/roads layers."}</p>
          <Button type="submit" variant="outline" disabled={isInstallingMapPack}>{isInstallingMapPack ? (locale === "ko" ? "확인 중…" : "Verifying…") : locale === "ko" ? "오프라인 팩 설치" : "Install offline map"}</Button>
        </form>
        {mapPackStatus && !damagedOfflineMapPack && <p className="form-note map-pack-status" role="status">{mapPackStatus}</p>}
        <span className="evidence-pill">{locale === "ko" ? "오프라인 일정 · 지역 지도 팩 없음" : "Offline itinerary · no regional map pack"}</span>
      </>}
    </section>
    <section className="tool-section"><h3>{locale === "ko" ? "현재 여행" : "Current trip"}</h3><div className="current-trip-heading"><p><strong>{trip.name}</strong><span> · {trip.timezone}</span></p><Button type="button" size="sm" variant="ghost" aria-label={locale === "ko" ? "여행 이름 바꾸기" : "Rename trip"} title={locale === "ko" ? "여행 이름 바꾸기" : "Rename trip"} onClick={() => { setTripNameDraft(trip.name); setTripRenameError(""); setIsRenamingTrip((value) => !value) }}><Pencil size={14} aria-hidden="true" /></Button></div>
      {isRenamingTrip && <form className="trip-rename-form" aria-label={locale === "ko" ? "여행 이름 바꾸기" : "Rename trip"} onSubmit={submitTripRename}><label className="visually-hidden" htmlFor="trip-name-draft">{locale === "ko" ? "여행 이름" : "Trip name"}</label><input id="trip-name-draft" name="tripName" value={tripNameDraft} onChange={(event) => { setTripNameDraft(event.target.value); setTripRenameError("") }} maxLength={240} autoFocus required />{tripRenameError && <p className="form-error" role="alert">{tripRenameError}</p>}<div className="tool-actions"><Button type="button" size="sm" variant="outline" onClick={() => { setTripNameDraft(trip.name); setTripRenameError(""); setIsRenamingTrip(false) }}><X size={14} aria-hidden="true" /> {locale === "ko" ? "취소" : "Cancel"}</Button><Button type="submit" size="sm"><Check size={14} aria-hidden="true" /> {locale === "ko" ? "저장" : "Save name"}</Button></div></form>}
      <p>{trip.legacySource || trip.sourceBundles?.length ? locale === "ko" ? `가져온 원본 파일 · ${(trip.legacySource?.files.length ?? 0) + (trip.sourceBundles ?? []).reduce((total, bundle) => total + bundle.files.length, 0)}` : `Imported source files · ${(trip.legacySource?.files.length ?? 0) + (trip.sourceBundles ?? []).reduce((total, bundle) => total + bundle.files.length, 0)}` : locale === "ko" ? "개인 여행" : "Personal trip"}</p>
      <Button className="reference-attach-button" variant="outline" onClick={onAddSourceFile}><FolderPlus size={14} /> {locale === "ko" ? "원본 파일 추가" : "Add source file"}</Button>
      <p className="form-note">{locale === "ko" ? "PDF 또는 지원되는 조사 ZIP을 이 기기에 저장합니다. 첨부 파일은 일정, 장소, 지도 점, 예약을 변경하지 않습니다." : "Stores a PDF or supported research ZIP on this device. Source files do not change activities, places, map points, or bookings."}</p>
    </section>
    <ImportedSourceLibrary files={[
      ...(trip.legacySource?.files ?? []),
      ...(trip.sourceBundles ?? []).flatMap((bundle) => bundle.files.map((file) => ({ ...file, bundleLabel: bundle.label }))),
    ]} locale={locale} />
    {trip.familyProfile && <section className="tool-section package-section"><h3>{locale === "ko" ? "여행 인원 및 돌봄" : "Travel party & care"}</h3>
      <p>{trip.familyProfile.adults ?? (locale === "ko" ? "미확인" : "Unknown")} {locale === "ko" ? "명 성인" : "adults"} · {trip.familyProfile.infantAgeMonths === null ? (locale === "ko" ? "영아 나이 미확인" : "infant age unknown") : `${trip.familyProfile.infantAgeMonths} ${locale === "ko" ? "개월 영아" : "month infant"}`}</p>
      {trip.familyProfile.policies.length > 0 && <details className="package-details"><summary>{locale === "ko" ? `가족 정책 · ${trip.familyProfile.policies.length}` : `Family policies · ${trip.familyProfile.policies.length}`}</summary><ul>{trip.familyProfile.policies.map((item, index) => <li key={index}>{item}</li>)}</ul></details>}
      {trip.familyProfile.warmRefuges.length > 0 && <details className="package-details"><summary>{locale === "ko" ? `온열 휴식처 · ${trip.familyProfile.warmRefuges.length}` : `Warm rest stops · ${trip.familyProfile.warmRefuges.length}`}</summary><ul>{trip.familyProfile.warmRefuges.map((item, index) => <li key={index}><strong>{item.place}</strong> · {item.status}{item.sourceUrl && <> · <a href={item.sourceUrl} target="_blank" rel="noopener noreferrer">Source ↗</a></>}</li>)}</ul></details>}
      {trip.familyProfile.operatorQuestions.map((item, index) => <p className="form-note" key={index}>{item}</p>)}
    </section>}
    {trip.planningConstraints && trip.planningConstraints.length > 0 && <section className="tool-section package-section"><h3>{locale === "ko" ? "여행 제약 조건" : "Trip constraints"}</h3><ul className="package-list">{trip.planningConstraints.map((item, index) => <li key={index}>{item}</li>)}</ul></section>}
    {trip.conditionalPlans && trip.conditionalPlans.length > 0 && <section className="tool-section package-section"><h3>{locale === "ko" ? "조건별 대안" : "Conditional alternatives"}</h3><details className="package-details"><summary>{locale === "ko" ? `${trip.conditionalPlans.length}개 대안 보기` : `Review ${trip.conditionalPlans.length} alternatives`}</summary>{trip.conditionalPlans.map((item) => <article className="package-entry" key={item.id}><strong>{item.day ? `${locale === "ko" ? "일차" : "Day"} ${item.day} · ` : ""}{item.trigger}</strong><p>{item.action}</p>{item.preserve.length > 0 && <small>{locale === "ko" ? "유지" : "Preserve"}: {item.preserve.join(" · ")}</small>}<span className="evidence-pill">{locale === "ko" ? "검토 전 조건부 대안" : "Conditional · review before use"}</span><Button type="button" size="sm" variant="outline" className="alternative-action" onClick={() => onExploreAlternative(item)}><Flag size={13} /> {locale === "ko" ? "시나리오로 탐색" : "Explore as scenario"}</Button></article>)}</details></section>}
    {trip.preflightTasks && trip.preflightTasks.length > 0 && <section className="tool-section package-section"><h3>{locale === "ko" ? "출발 전 확인" : "Preflight checks"}</h3><details className="package-details"><summary>{locale === "ko" ? `${trip.preflightTasks.length}개 확인 항목` : `${trip.preflightTasks.length} checks`}</summary><ul>{trip.preflightTasks.map((item, index) => <li key={index}><strong>{item.when} · {item.task}</strong><small>{item.status} · {item.detail}</small></li>)}</ul></details></section>}
    {trip.openItems && trip.openItems.length > 0 && <section className="tool-section package-section"><h3>{locale === "ko" ? "미해결 항목" : "Open items"}</h3><details className="package-details"><summary>{locale === "ko" ? `${trip.openItems.length}개 미해결` : `${trip.openItems.length} unresolved`}</summary><ul>{trip.openItems.map((item) => <li key={item.id}><strong>{item.id} · {item.status}</strong><small>{item.detail}</small></li>)}</ul></details></section>}
    <section className="tool-section"><h3>{locale === "ko" ? "경로 참조 제공자" : "Route reference provider"}</h3>
      <p>{locale === "ko" ? "API 키가 필요 없는 Valhalla 경로 제공자를 선택하거나 로컬 서버를 사용하세요. 요청은 명시적으로 누를 때만 전송되며 지도 경로는 추정 참조입니다." : "Choose a no-key Valhalla route service or a local server. Requests are sent only after an explicit action; returned lines are modeled references."}</p>
      <div className="tool-actions provider-presets">
        <Button type="button" size="sm" variant="outline" onClick={() => selectRoutePreset("https://valhalla1.openstreetmap.de")}>{locale === "ko" ? "공개 Valhalla 사용" : "Use public Valhalla demo"}</Button>
        <Button type="button" size="sm" variant="outline" onClick={() => selectRoutePreset("http://localhost:8002")}>{locale === "ko" ? "로컬 Valhalla 사용" : "Use local Valhalla"}</Button>
        <Button type="button" size="sm" variant="outline" onClick={() => selectRoutePreset("http://127.0.0.1:5000/route/v1/foot")}>{locale === "ko" ? "로컬 OSRM 도보 사용" : "Use local OSRM foot"}</Button>
      </div>
      <p className="form-note">{locale === "ko" ? <>FOSSGIS 공개 데모는 무료·최선 노력 제공이며 사용량 제한과 서비스 보장이 없습니다. 공개 서버에는 요청 시 좌표 쌍만 전송됩니다. OSRM 도보 프로필은 로컬 foot graph가 필요합니다. <a href="https://github.com/valhalla/valhalla#demo-server" target="_blank" rel="noopener noreferrer">Valhalla 제공자 안내 ↗</a></> : <>The FOSSGIS demo is free, best-effort, fair-use, and has no service guarantee. Public requests send endpoint coordinates. The OSRM foot profile needs a local foot graph. <a href="https://github.com/valhalla/valhalla#demo-server" target="_blank" rel="noopener noreferrer">Valhalla provider guidance ↗</a></>}</p>
      <div className="walking-route-batch" aria-label={locale === "ko" ? "일괄 도보 경로" : "Walking route batch"}>
        <div className="route-batch-summary">
          <span className="route-tool-icon" aria-hidden="true"><Footprints size={16} /></span>
          <div><strong>{day ? `${day.label} · ${locale === "ko" ? "도보 경로" : "Walking routes"}` : (locale === "ko" ? "일자를 선택하세요" : "Select a day")}</strong>
            <small>{walkRoutePlan
              ? (locale === "ko"
                ? `${walkRoutePlan.eligible.length}개 경로 준비${walkRoutesNeedCoordinates ? ` · ${walkRoutesNeedCoordinates}개 좌표 필요` : ""}${walkRoutesNeedReview ? ` · ${walkRoutesNeedReview}개 경로 검토 필요` : ""}${walkRoutePlan.omittedCount ? ` · ${walkRoutePlan.omittedCount}개 다음 묶음` : ""}`
                : `${walkRoutePlan.eligible.length} ready${walkRoutesNeedCoordinates ? ` · ${walkRoutesNeedCoordinates} need coordinates` : ""}${walkRoutesNeedReview ? ` · ${walkRoutesNeedReview} need route review` : ""}${walkRoutePlan.omittedCount ? ` · ${walkRoutePlan.omittedCount} left for another batch` : ""}`)
              : (locale === "ko" ? "선택한 날짜의 미해결 도보 연결을 함께 만듭니다." : "Build unresolved walking connections for the selected day together.")}</small>
          </div>
        </div>
        <div className="tool-actions">
          <Button type="button" size="sm" variant="outline" disabled={!day || !routeProviderEndpoint || !walkRoutePlan?.eligible.length || isBuildingRoutes} onClick={() => void buildWalkingRoutes(day?.id ?? null)}>
            {isBuildingRoutes ? (locale === "ko" ? "경로 요청 중…" : "Building routes…") : locale === "ko" ? `선택한 날짜 경로 ${walkRoutePlan?.eligible.length ?? 0}개 만들기` : `Build ${walkRoutePlan?.eligible.length ?? 0} for selected day`}
          </Button>
          <Button type="button" size="sm" disabled={!routeProviderEndpoint || !tripWalkRoutesReady || isBuildingRoutes} onClick={() => void buildWalkingRoutes(null)}>
            {isBuildingRoutes ? (locale === "ko" ? "경로 요청 중…" : "Building routes…") : locale === "ko" ? `여행 전체 경로 ${tripWalkRoutesReady}개 만들기` : `Build all ${tripWalkRoutesReady} ready walks`}
          </Button>
        </div>
        <small>{locale === "ko" ? `여행 전체 · ${tripWalkRoutesBlocked}개 좌표 필요 · ${tripWalkRoutesNeedReview}개 검토 필요` : `Whole trip · ${tripWalkRoutesBlocked} need coordinates · ${tripWalkRoutesNeedReview} need review`}</small>
        {routeBatchStatus && <p className="form-note" role="status">{routeBatchStatus}</p>}
      </div>
      <label className="route-auto-refresh"><input type="checkbox" checked={autoRefreshWalkRoutes} onChange={(event) => onSetAutoRefreshWalkRoutes(event.currentTarget.checked)} />
        <span><strong>{locale === "ko" ? "영향받은 도보 경로 자동 새로고침" : "Automatically refresh affected walks"}</strong>
          <small>{locale === "ko" ? "선택 시 경로 endpoint에 출발·도착 좌표만 전송합니다. 기본값은 꺼짐입니다." : "Opt in to send only affected endpoint coordinates to the configured route server. Off by default."}</small></span>
      </label>
      <div className="place-resolution-tools">
        <div className="route-batch-summary">
          <span className="route-tool-icon" aria-hidden="true"><MapPin size={16} /></span>
          <div><strong>{locale === "ko" ? "여행 전체의 장소 좌표" : "Resolve places across the trip"}</strong>
            <small>{locale === "ko" ? `${unresolvedPlaces.length}개 좌표 미확인 · 로컬 출처 점 ${localReferencePlaceCount}개 · 예약과 가족 메모는 검색에서 제외` : `${unresolvedPlaces.length} places without coordinates · ${localReferencePlaceCount} local source matches · bookings and family notes stay out of search`}</small>
          </div>
        </div>
        {pendingUnselectedLodgingPlaces.length > 0 && <p className="form-note" role="note">{locale === "ko" ? "선택되지 않은 숙소는 시나리오에서 선택될 때까지 장소 검색과 경로 재계산에서 제외됩니다." : "Unselected lodging stays out of place lookup and route recalculation until you choose it in a scenario."}</p>}
        <div className="tool-actions provider-presets">
          <Button type="button" size="sm" variant="outline" onClick={() => saveResolverPreset("https://nominatim.openstreetmap.org")}>{locale === "ko" ? "공개 Nominatim · 1회 여행 검색" : "Public Nominatim · one trip lookup"}</Button>
          <Button type="button" size="sm" variant="outline" onClick={() => saveResolverPreset("http://localhost:8080")}>{locale === "ko" ? "로컬 Nominatim" : "Use local Nominatim"}</Button>
        </div>
        <form className="route-provider-form" onSubmit={savePlaceResolver}>
          <label>{locale === "ko" ? "Nominatim 호환 검색 endpoint" : "Nominatim-compatible geocoder"}<input aria-label="Place resolver endpoint URL" type="url" inputMode="url" autoComplete="off" placeholder="https://nominatim.openstreetmap.org" value={placeResolverEndpointInput} onChange={(event) => { setPlaceResolverEndpointInput(event.target.value); setPlaceResolverError("") }} /></label>
          {placeResolverError && <p className="form-error" role="alert">{placeResolverError}</p>}
          <div className="tool-actions"><Button type="submit" size="sm">{locale === "ko" ? "지오코더 저장" : "Save geocoder"}</Button><Button type="button" size="sm" variant="outline" onClick={() => { window.localStorage.removeItem(placeResolverEndpointStorageKey); setPlaceResolverEndpoint(""); setPlaceResolverEndpointInput(""); setAllowExternalPlaceLookup(false); setResolutionBatch(null); setPlaceResolverError("") }}>{locale === "ko" ? "지우기" : "Clear"}</Button></div>
        </form>
        <p className="form-note">{locale === "ko" ? "검색 시 장소명, 현지 이름, 주소, 원본의 지도 검색 별칭과 근처의 알려진 장소 영역만 보냅니다. 예약, 비용, 가족 메모는 제외됩니다. 외부 제공자를 쓰면 이 검색 정보가 해당 운영자에게 전달됩니다. 결과는 이 기기에 30일 캐시되며 미확인 대표점 후보입니다." : "Search sends place and local names, addresses, source-provided map aliases, and a nearby known-place area when available. Bookings, costs, and family notes are excluded. An external provider receives these search details. Results are cached on this device for 30 days and remain unverified representative-point candidates."}</p>
        {publicNominatim && <p className="form-note" role="note">{locale === "ko" ? <>공개 Nominatim은 소규모 1회 검색용 공유 서비스입니다. 한 번에 하나씩, 초당 최대 1회로 요청하고 결과를 캐시합니다. 개인정보나 비밀 정보를 보내지 마세요. 반복·대량 검색에는 로컬 서버를 사용하세요. <a href="https://operations.osmfoundation.org/policies/nominatim/" target="_blank" rel="noopener noreferrer">공식 사용 정책 ↗</a></> : <>Public Nominatim is a shared service for a small, one-time lookup. Requests run serially, at most one per second, and results are cached. Do not send personal or confidential information. Use a local server for recurring or larger batches. <a href="https://operations.osmfoundation.org/policies/nominatim/" target="_blank" rel="noopener noreferrer">Official usage policy ↗</a></>}</p>}
        {placeResolverEndpoint && !localPlaceResolver && <label className="check-field place-lookup-consent"><input type="checkbox" checked={allowExternalPlaceLookup} onChange={(event) => setAllowExternalPlaceLookup(event.currentTarget.checked)} />{locale === "ko" ? "이 외부 geocoder에 장소 이름, 주소, 근처 검색 영역을 보내는 데 동의합니다." : "Allow this external geocoder to receive place names, addresses, and the nearby search area."}</label>}
        <div className="tool-actions">
          <Button type="button" size="sm" variant="outline" disabled={!unresolvedPlaces.length || (!placeResolverEndpoint && !localReferencePlaceCount) || (Boolean(placeResolverEndpoint) && !localPlaceResolver && !allowExternalPlaceLookup && !localReferencePlaceCount) || Boolean(currentResolutionBatch?.isRunning)} onClick={() => void searchAllTripPlaces()}>
            {currentResolutionBatch?.isRunning ? (locale === "ko" ? `검색 중 ${currentResolutionBatch.completed}/${currentResolutionBatch.total}` : `Searching ${currentResolutionBatch.completed}/${currentResolutionBatch.total}`) : locale === "ko" ? `${unresolvedPlaces.length}개 미해결 장소 찾기` : `Find ${unresolvedPlaces.length} unresolved ${unresolvedPlaces.length === 1 ? "place" : "places"}`}
          </Button>
          {currentResolutionBatch?.isRunning && <Button type="button" size="sm" variant="ghost" onClick={cancelPlaceResolution}>{locale === "ko" ? "취소" : "Cancel"}</Button>}
        </div>
      </div>
      {currentResolutionBatch && <section className="place-resolution-results" aria-label={locale === "ko" ? "장소 예외 검토 대기열" : "Place match exception review queue"}>
        <div className="source-library-heading"><h4>{locale === "ko" ? "장소 예외 검토" : "Place exceptions"}</h4><span>{currentResolutionBatch.completed} / {currentResolutionBatch.total} {locale === "ko" ? "검색" : "searches"}</span></div>
        {currentResolutionBatch.automaticallyResolved > 0 && <p className="form-note" role="status">{locale === "ko" ? `${currentResolutionBatch.automaticallyResolved}개 고유 이름 일치를 미확인 참조점으로 저장했습니다.` : `Saved ${currentResolutionBatch.automaticallyResolved} unique name match${currentResolutionBatch.automaticallyResolved === 1 ? "" : "es"} as unverified reference point${currentResolutionBatch.automaticallyResolved === 1 ? "" : "s"}.`}</p>}
        {currentResolutionBatch.message && <p className="form-note" role="status">{currentResolutionBatch.message}</p>}
        {currentResolutionBatch.noCandidatePlaces > 0 && <p className="form-note" role="status">{locale === "ko" ? `${currentResolutionBatch.noCandidatePlaces}개 장소에 출처 후보가 없어 좌표를 미확인 상태로 유지했습니다.` : `${currentResolutionBatch.noCandidatePlaces} places had no source match; their coordinates remain unknown.`}</p>}
        {currentResolutionBatch.staleCount > 0 && <p className="form-note" role="status">{locale === "ko" ? `${currentResolutionBatch.staleCount}개 결과는 장소 변경으로 버렸습니다.` : `${currentResolutionBatch.staleCount} results were discarded because a place changed during search.`}</p>}
        {currentResolutionBatch.results.map((review) => {
          const validPlaces = review.job.placeIds.map((placeId) => trip.places.find((place) => place.id === placeId)).filter((place): place is Trip["places"][number] => Boolean(place))
          const current = validPlaces.length === review.job.placeIds.length && validPlaces.every((place) => placeResolutionRevision(place) === review.revisions[place.id] && !place.coordinate)
          if (!current) return null
          const strongMatches = review.candidates.filter((candidate) => placeResolutionMatch(review.job.place, candidate) === "strong").length
          const exception = !review.candidates.length || strongMatches !== 1
          return <article className="place-resolution-group" key={review.key}>
            <div className="place-resolution-group-heading"><strong>{validPlaces.map((place) => locale === "ko" && place.localName ? place.localName : place.name).join(" · ")}</strong><span className={exception ? "match-confidence ambiguous" : "match-confidence strong"}>{exception ? locale === "ko" ? "직접 확인 필요" : "Needs review" : locale === "ko" ? "이름 일치 후보" : "Name match · verify"}</span></div>
            {!review.candidates.length ? <p className="form-note">{locale === "ko" ? "후보가 없습니다. 좌표는 변경하지 않았습니다." : "No candidates found. Coordinates were left unchanged."}</p> : review.candidates.map((candidate) => {
              const match = placeResolutionMatch(review.job.place, candidate)
              const confidence = match === "strong" ? locale === "ko" ? "이름 일치" : "Name agrees" : match === "possible" ? locale === "ko" ? "부분 일치" : "Partial match" : locale === "ko" ? "불확실" : "Weak match"
              const sourceLabel = candidate.sourceKind === "openstreetmap"
                ? locale === "ko" ? "OpenStreetMap 검색 후보" : "OpenStreetMap search candidate"
                : locale === "ko" ? `첨부 GeoJSON · ${candidate.sourceName ?? candidate.referenceFile}` : `Attached GeoJSON · ${candidate.sourceName ?? candidate.referenceFile}`
              return <article className="place-resolution-candidate" key={placeResolutionCandidateIdentity(candidate)}>
                <div><strong>{candidate.displayName}</strong><small>{[confidence, candidate.category, candidate.type, `${candidate.coordinate[1].toFixed(5)}, ${candidate.coordinate[0].toFixed(5)}`].filter(Boolean).join(" · ")}</small>
                  {candidate.address && <small>{locale === "ko" ? `출처 주소 · ${candidate.address} · 미확인` : `Source address · ${candidate.address} · unverified`}</small>}
                  {candidate.sourceNote && <small className="place-source-note">{locale === "ko" ? "출처 메모 · 미검증" : "Source note · unverified"}: {candidate.sourceNote}</small>}
                  {candidate.sourceUrl ? <a href={candidate.sourceUrl} target="_blank" rel="noopener noreferrer">{sourceLabel} ↗</a> : <small>{sourceLabel} · {candidate.referenceSha256?.slice(0, 12)}</small>}</div>
                <Button type="button" size="sm" variant="outline" aria-label={`${locale === "ko" ? "미확인 대표점 후보로 선택" : "Use as unverified point candidate"}: ${candidate.displayName}`} onClick={() => chooseResolutionCandidate(review, candidate)}>{review.job.placeIds.length > 1 ? locale === "ko" ? `${review.job.placeIds.length}개 장소에 적용` : `Use for ${review.job.placeIds.length} places` : locale === "ko" ? "후보 선택" : "Use candidate"}</Button>
              </article>
            })}
          </article>
        })}
        {!currentResolutionBatch.results.length && !currentResolutionBatch.isRunning && <p className="form-note">{currentResolutionBatch.automaticallyResolved > 0 ? locale === "ko" ? "모호한 예외가 없습니다." : "No ambiguous place matches remain." : locale === "ko" ? "검토할 후보가 없습니다." : "No candidates are waiting for review."}</p>}
      </section>}
      <div className="local-route-reference-import">
        <p>{locale === "ko" ? "이 기기에서 만든 보행·대중교통 경로 참고 파일을 적용합니다. 일치하는 구간과 출처가 있는 운영 안내만 작업 시나리오에 추가하며, 기준 일정과 시간표는 바꾸지 않습니다." : "Apply a local walking and transit reference package. Matching geometry and sourced operator guidance enter a working scenario; the baseline and timetable stay unchanged."}</p>
        <input ref={localRouteReferenceInput} className="visually-hidden" type="file" aria-label={locale === "ko" ? "로컬 경로 참조 가져오기" : "Import local route references"} accept="application/json,.json" onChange={(event) => void importLocalRouteReferences(event)} />
        <Button type="button" size="sm" variant="outline" disabled={isImportingLocalRouteReferences} onClick={() => localRouteReferenceInput.current?.click()}><Upload size={14} /> {isImportingLocalRouteReferences ? (locale === "ko" ? "참조 확인 중…" : "Checking references…") : locale === "ko" ? "로컬 경로 참조 가져오기" : "Import local route references"}</Button>
        {localRouteReferenceStatus && <p className="form-note" role="status">{localRouteReferenceStatus}</p>}
      </div>
      <form className="route-provider-form" onSubmit={saveRouteEndpoint}>
        <label>{locale === "ko" ? "Valhalla 또는 OSRM endpoint URL" : "Valhalla or OSRM endpoint URL"}<input aria-label="Route provider endpoint URL" type="url" inputMode="url" autoComplete="off" placeholder="https://your-server.example or http://localhost:5000/route/v1/foot" value={routeEndpointInput} onChange={(event) => { setRouteEndpointInput(event.target.value); setRouteEndpointError("") }} /></label>
        <p className="form-note">{locale === "ko" ? "HTTPS 또는 이 기기의 로컬 서버만 허용합니다. URL은 이 기기에만 저장됩니다. URL에 API 키나 비밀 정보를 넣지 마세요. 저장만으로는 요청이 전송되지 않습니다. 경로 요청을 누를 때 출발·도착 좌표가 이 서버로 전송됩니다. 서버가 브라우저 CORS 요청을 허용해야 합니다. GTFS 데이터 제공 여부와 최신성은 서버 설정에 따르며 시간표·운행 여부가 확인되는 것은 아닙니다." : "Use HTTPS or this device’s localhost. The endpoint stays in this browser. Do not put API keys or secrets in the URL. Saving it sends no request. Coordinates are sent to this server only when you explicitly request a route. The server must allow browser CORS. Transit coverage and freshness depend on its GTFS data; a route result does not confirm an operator timetable or service."}</p>
        {routeEndpointError && <p className="form-error" role="alert">{routeEndpointError}</p>}
        <div className="tool-actions"><Button type="submit" size="sm">{locale === "ko" ? "경로 제공자 저장" : "Save route provider"}</Button><Button type="button" size="sm" variant="outline" onClick={() => { const error = onSaveRouteProviderEndpoint(""); setRouteEndpointError(error ?? ""); if (!error) setRouteEndpointInput("") }}>{locale === "ko" ? "지우기" : "Clear"}</Button></div>
      </form>
    </section>
    <section className="tool-section"><h3>{locale === "ko" ? "지도 글꼴 라이선스" : "Map label license"}</h3><p>Noto Sans glyph data · SIL Open Font License 1.1</p><a href={`${import.meta.env.BASE_URL}glyphs/OFL.txt`} target="_blank" rel="noopener noreferrer">{locale === "ko" ? "라이선스 보기 ↗" : "View license ↗"}</a></section>
  </div>
}
