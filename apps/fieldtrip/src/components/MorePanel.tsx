import { Suspense, lazy, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react"
import { Check, ChevronDown, Download, Flag, Footprints, FolderPlus, MapPin, Moon, Pencil, Plus, Settings2, Sun, Trash2, Upload, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { HokkaidoExecutionReferencePreview } from "@/components/HokkaidoExecutionReferencePreview"
import { RouteSourcePreview } from "@/components/RouteSourcePreview"
import { parseRouteSourcePreview } from "@/domain/route-source-preview"
import { validateFamilySyncEndpoint, type FamilySyncCredentials } from "@/domain/family-sync"
import { label, type LabelKey, type Locale } from "@/domain/labels"
import { buildWalkRouteBatch } from "@/domain/route-batch"
import { findPlaceResolutionCandidates, placeResolverSearchUrl, type PlaceResolutionCandidate } from "@/domain/place-resolution"
import type { AppStore, ConditionalPlan, DayPlan, Trip } from "@/domain/model"
import type { OfflineMapPack } from "@/lib/database"

const familySyncEndpointStorageKey = "fieldtrip.family-sync-endpoint"
const placeResolverEndpointStorageKey = "fieldtrip.place-resolver-endpoint"
const HokkaidoMealResearch = lazy(() => import("@/components/HokkaidoMealResearch").then((module) => ({ default: module.HokkaidoMealResearch })))

function formatMapPackSize(sizeBytes: number) {
  if (sizeBytes < 1_048_576) return `${Math.max(1, Math.round(sizeBytes / 1024))} KiB`
  return `${(sizeBytes / 1_048_576).toFixed(1)} MiB`
}

type ImportedSourceFile = NonNullable<Trip["legacySource"]>["files"][number] & { bundleLabel?: string }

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

export function MorePanel({ trip, store, locale, day, offlineMapPack, damagedOfflineMapPack, mapPackStatus, isInstallingMapPack, isFamilySyncing, onFamilySync, onInstallMapPack, onRemoveMapPack, onNew, onDuplicate, onArchive, onRenameTrip, onExport, onExportEncrypted, onImport, onImportLocalRouteReferences, onAddSourceFile, onPrint, onTheme, theme, routeProviderEndpoint, autoRefreshWalkRoutes, onSetAutoRefreshWalkRoutes, onBuildWalkingRoutes, onSavePlaceResolution, onSaveRouteProviderEndpoint, onExploreAlternative, onReady }: { trip: Trip; store: AppStore; locale: Locale; day: DayPlan | null; offlineMapPack: OfflineMapPack | null; damagedOfflineMapPack: OfflineMapPack | null; mapPackStatus: string; isInstallingMapPack: boolean; isFamilySyncing: boolean; onFamilySync: (credentials: FamilySyncCredentials) => Promise<string>; onInstallMapPack: (event: FormEvent<HTMLFormElement>) => void; onRemoveMapPack: () => void; onNew: () => void; onDuplicate: () => void; onArchive: () => void; onRenameTrip: (name: string) => void; onExport: () => void; onExportEncrypted: (passphrase: string) => void; onImport: () => void; onImportLocalRouteReferences: (file: File) => Promise<string>; onAddSourceFile: () => void; onPrint: () => void; onTheme: (theme: "light" | "dark" | "system") => void; theme: "light" | "dark" | "system"; routeProviderEndpoint: string; autoRefreshWalkRoutes: boolean; onSetAutoRefreshWalkRoutes: (enabled: boolean) => void; onBuildWalkingRoutes: (dayId: string) => Promise<string>; onSavePlaceResolution: (placeId: string, candidate: PlaceResolutionCandidate) => boolean; onSaveRouteProviderEndpoint: (endpoint: string) => string | null; onExploreAlternative: (plan: ConditionalPlan) => void; onReady: (ready: boolean) => void }) {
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
  const [resolutionPlaceId, setResolutionPlaceId] = useState("")
  const [resolutionCandidates, setResolutionCandidates] = useState<PlaceResolutionCandidate[]>([])
  const [resolutionStatus, setResolutionStatus] = useState("")
  const [isResolvingPlace, setIsResolvingPlace] = useState(false)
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
  const unresolvedPlaces = [...new Set((day?.activities ?? []).filter((activity) => activity.status !== "skipped" && activity.placeId).map((activity) => activity.placeId!))]
    .map((placeId) => trip.places.find((place) => place.id === placeId))
    .filter((place): place is Trip["places"][number] => Boolean(place && !place.coordinate))
  const selectedResolutionPlace = unresolvedPlaces.find((place) => place.id === resolutionPlaceId) ?? unresolvedPlaces[0]
  const walkRoutePlan = day ? buildWalkRouteBatch(day, trip.places) : null
  const walkRoutesNeedCoordinates = walkRoutePlan?.blocked.filter((item) => item.reason !== "needs_review").length ?? 0
  const walkRoutesNeedReview = walkRoutePlan?.blocked.filter((item) => item.reason === "needs_review").length ?? 0
  const saveRouteEndpoint = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const error = onSaveRouteProviderEndpoint(routeEndpointInput)
    setRouteEndpointError(error ?? "")
    if (!error) setRouteEndpointInput(routeEndpointInput.trim())
  }
  const savePlaceResolver = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    try {
      const validated = new URL(placeResolverSearchUrl(placeResolverEndpointInput, "Fieldtrip endpoint check", locale))
      const endpoint = `${validated.origin}${validated.pathname}`
      window.localStorage.setItem(placeResolverEndpointStorageKey, endpoint)
      setPlaceResolverEndpoint(endpoint)
      setPlaceResolverEndpointInput(endpoint)
      setPlaceResolverError("")
      setResolutionStatus(locale === "ko" ? "검색 endpoint를 이 기기에 저장했습니다." : "Place resolver saved on this device. No search was sent.")
    } catch (error) {
      setPlaceResolverError(error instanceof Error ? error.message : "Enter a valid HTTPS place resolver URL.")
    }
  }
  const searchSelectedPlace = async () => {
    if (!selectedResolutionPlace || !placeResolverEndpoint) return
    setResolutionCandidates([])
    setResolutionStatus("")
    setIsResolvingPlace(true)
    try {
      const candidates = await findPlaceResolutionCandidates(placeResolverEndpoint, selectedResolutionPlace, locale)
      setResolutionCandidates(candidates)
      setResolutionStatus(candidates.length
        ? (locale === "ko" ? `${candidates.length}개 후보를 찾았습니다. 장소를 확인한 뒤 선택하세요.` : `${candidates.length} candidates found. Review the place before choosing it.`)
        : (locale === "ko" ? "일치 후보를 찾지 못했습니다. 좌표는 변경되지 않았습니다." : "No matching places found. Coordinates were not changed."))
    } catch (error) {
      setResolutionStatus(error instanceof Error ? error.message : "Place search failed. No trip data was changed.")
    } finally {
      setIsResolvingPlace(false)
    }
  }
  const chooseResolutionCandidate = (candidate: PlaceResolutionCandidate) => {
    if (!selectedResolutionPlace || !onSavePlaceResolution(selectedResolutionPlace.id, candidate)) {
      setResolutionStatus(locale === "ko" ? "저장하지 못했습니다. 장소에 이미 좌표가 있는지 확인하세요." : "This match could not be saved. The place may already have coordinates.")
      return
    }
    setResolutionCandidates([])
    setResolutionStatus(locale === "ko" ? "미확인 대표 좌표로 저장했습니다. 정확한 입구와 가족 접근성을 확인하세요." : "Saved as an unverified representative point. Confirm the exact entrance and family access.")
  }
  const buildDayWalkingRoutes = async () => {
    if (!day) return
    setIsBuildingRoutes(true)
    setRouteBatchStatus("")
    try { setRouteBatchStatus(await onBuildWalkingRoutes(day.id)) }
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
      <p>{locale === "ko" ? "선택 사항입니다. 직접 운영하는 Valhalla 서버를 설정하면 도로·보행·GTFS 대중교통 경로 참조를 요청할 수 있습니다." : "Optional. Configure a Valhalla server you trust to request road, walking, or GTFS-backed public transport route references."}</p>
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
        <Button type="button" size="sm" variant="outline" disabled={!day || !routeProviderEndpoint || !walkRoutePlan?.eligible.length || isBuildingRoutes} onClick={() => void buildDayWalkingRoutes()}>
          {isBuildingRoutes ? (locale === "ko" ? "경로 요청 중…" : "Building routes…") : locale === "ko" ? "준비된 경로 만들기" : `Build ${walkRoutePlan?.eligible.length ?? 0} walking routes`}
        </Button>
        {routeBatchStatus && <p className="form-note" role="status">{routeBatchStatus}</p>}
      </div>
      <label className="route-auto-refresh"><input type="checkbox" checked={autoRefreshWalkRoutes} onChange={(event) => onSetAutoRefreshWalkRoutes(event.currentTarget.checked)} />
        <span><strong>{locale === "ko" ? "영향받은 도보 경로 자동 새로고침" : "Automatically refresh affected walks"}</strong>
          <small>{locale === "ko" ? "선택 시 경로 endpoint에 출발·도착 좌표만 전송합니다. 기본값은 꺼짐입니다." : "Opt in to send only affected endpoint coordinates to the configured route server. Off by default."}</small></span>
      </label>
      <div className="place-resolution-tools">
        <div className="route-batch-summary">
          <span className="route-tool-icon" aria-hidden="true"><MapPin size={16} /></span>
          <div><strong>{locale === "ko" ? "좌표 없는 장소 찾기" : "Resolve a missing place"}</strong>
            <small>{day ? `${locale === "ko" ? `${unresolvedPlaces.length}개 장소 · ` : `${unresolvedPlaces.length} ${unresolvedPlaces.length === 1 ? "place" : "places"} · `}${day.label}` : (locale === "ko" ? "먼저 여행 날짜를 선택하세요." : "Choose a trip day first.")}</small>
          </div>
        </div>
        {unresolvedPlaces.length > 0 && <>
          <label>{locale === "ko" ? "장소" : "Place"}<select aria-label={locale === "ko" ? "좌표를 찾을 장소" : "Place to resolve"} value={selectedResolutionPlace?.id ?? ""} onChange={(event) => { setResolutionPlaceId(event.target.value); setResolutionCandidates([]); setResolutionStatus("") }}>
            {unresolvedPlaces.map((place) => <option key={place.id} value={place.id}>{locale === "ko" && place.localName ? place.localName : place.name}</option>)}
          </select></label>
          <div className="tool-actions"><Button type="button" size="sm" variant="outline" disabled={!placeResolverEndpoint || isResolvingPlace} onClick={() => void searchSelectedPlace()}>
            {isResolvingPlace ? (locale === "ko" ? "검색 중…" : "Searching…") : locale === "ko" ? "후보 검색" : "Search candidates"}
          </Button></div>
          {resolutionCandidates.length > 0 && <div className="place-resolution-results" aria-label={locale === "ko" ? "장소 후보" : "Place candidates"}>
            {resolutionCandidates.map((candidate) => <article className="place-resolution-candidate" key={`${candidate.osmType}:${candidate.osmId}`}>
              <div><strong>{candidate.displayName}</strong><small>{[candidate.category, candidate.type, `${candidate.coordinate[1].toFixed(5)}, ${candidate.coordinate[0].toFixed(5)}`].filter(Boolean).join(" · ")}</small>
                <a href={candidate.sourceUrl} target="_blank" rel="noopener noreferrer">{locale === "ko" ? "OpenStreetMap 출처 ↗" : "OpenStreetMap source ↗"}</a></div>
              <Button type="button" size="sm" variant="outline" aria-label={`${locale === "ko" ? "대표 좌표로 선택" : "Use as representative point"}: ${candidate.displayName}`} onClick={() => chooseResolutionCandidate(candidate)}>{locale === "ko" ? "이 장소 선택" : "Choose match"}</Button>
            </article>)}
          </div>}
          {resolutionStatus && <p className="form-note" role="status">{resolutionStatus}</p>}
        </>}
        <form className="route-provider-form" onSubmit={savePlaceResolver}>
          <label>{locale === "ko" ? "장소 검색 endpoint" : "Place resolver endpoint"}<input aria-label="Place resolver endpoint URL" type="url" inputMode="url" autoComplete="off" placeholder="https://your-geocoder.example/nominatim" value={placeResolverEndpointInput} onChange={(event) => { setPlaceResolverEndpointInput(event.target.value); setPlaceResolverError("") }} /></label>
          <p className="form-note">{locale === "ko" ? "검색을 누를 때 선택한 장소의 이름·현지 이름·주소만 전송됩니다. 여행 제목, 예약, 가족 메모는 보내지 않습니다. 후보는 미확인 대표 좌표로 저장되며 입구나 유모차 접근성을 확인하지 않습니다." : "A search sends only this place’s name, local name, and address. Trip title, bookings, and family notes are not sent. Chosen matches stay unverified representative points; they do not establish an entrance or stroller access."}</p>
          {placeResolverError && <p className="form-error" role="alert">{placeResolverError}</p>}
          <div className="tool-actions"><Button type="submit" size="sm">{locale === "ko" ? "검색 endpoint 저장" : "Save resolver"}</Button><Button type="button" size="sm" variant="outline" onClick={() => { window.localStorage.removeItem(placeResolverEndpointStorageKey); setPlaceResolverEndpoint(""); setPlaceResolverEndpointInput(""); setPlaceResolverError("") }}>{locale === "ko" ? "지우기" : "Clear"}</Button></div>
        </form>
      </div>
      <div className="local-route-reference-import">
        <p>{locale === "ko" ? "이 기기에서 만든 보행 경로 참고 파일을 적용합니다. 일치하는 구간만 작업 시나리오에 추가하며, 기준 일정·시간표·운행 정보는 바꾸지 않습니다." : "Apply a locally generated walking-route reference file. Only matching segments are added to a working scenario; the baseline, timetable, and service facts stay unchanged."}</p>
        <input ref={localRouteReferenceInput} className="visually-hidden" type="file" aria-label={locale === "ko" ? "로컬 경로 참조 가져오기" : "Import local route references"} accept="application/json,.json" onChange={(event) => void importLocalRouteReferences(event)} />
        <Button type="button" size="sm" variant="outline" disabled={isImportingLocalRouteReferences} onClick={() => localRouteReferenceInput.current?.click()}><Upload size={14} /> {isImportingLocalRouteReferences ? (locale === "ko" ? "참조 확인 중…" : "Checking references…") : locale === "ko" ? "로컬 경로 참조 가져오기" : "Import local route references"}</Button>
        {localRouteReferenceStatus && <p className="form-note" role="status">{localRouteReferenceStatus}</p>}
      </div>
      <form className="route-provider-form" onSubmit={saveRouteEndpoint}>
        <label>{locale === "ko" ? "Valhalla endpoint URL" : "Valhalla endpoint URL"}<input aria-label="Valhalla endpoint URL" type="url" inputMode="url" autoComplete="off" placeholder="https://your-server.example" value={routeEndpointInput} onChange={(event) => { setRouteEndpointInput(event.target.value); setRouteEndpointError("") }} /></label>
        <p className="form-note">{locale === "ko" ? "HTTPS 또는 이 기기의 로컬 서버만 허용합니다. URL은 이 기기에만 저장됩니다. URL에 API 키나 비밀 정보를 넣지 마세요. 저장만으로는 요청이 전송되지 않습니다. 경로 요청을 누를 때 출발·도착 좌표가 이 서버로 전송됩니다. 서버가 브라우저 CORS 요청을 허용해야 합니다. GTFS 데이터 제공 여부와 최신성은 서버 설정에 따르며 시간표·운행 여부가 확인되는 것은 아닙니다." : "Use HTTPS or this device’s localhost. The endpoint stays in this browser. Do not put API keys or secrets in the URL. Saving it sends no request. Coordinates are sent to this server only when you explicitly request a route. The server must allow browser CORS. Transit coverage and freshness depend on its GTFS data; a route result does not confirm an operator timetable or service."}</p>
        {routeEndpointError && <p className="form-error" role="alert">{routeEndpointError}</p>}
        <div className="tool-actions"><Button type="submit" size="sm">{locale === "ko" ? "endpoint 저장" : "Save endpoint"}</Button><Button type="button" size="sm" variant="outline" onClick={() => { const error = onSaveRouteProviderEndpoint(""); setRouteEndpointError(error ?? ""); if (!error) setRouteEndpointInput("") }}>{locale === "ko" ? "지우기" : "Clear"}</Button></div>
      </form>
    </section>
    <section className="tool-section"><h3>{locale === "ko" ? "지도 글꼴 라이선스" : "Map label license"}</h3><p>Noto Sans glyph data · SIL Open Font License 1.1</p><a href={`${import.meta.env.BASE_URL}glyphs/OFL.txt`} target="_blank" rel="noopener noreferrer">{locale === "ko" ? "라이선스 보기 ↗" : "View license ↗"}</a></section>
  </div>
}
