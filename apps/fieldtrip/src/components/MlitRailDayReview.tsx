import { useLayoutEffect, useId, useMemo, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { findMlitRailDayRouteCandidates, loadMlitHokkaidoRailNetwork, MLIT_HOKKAIDO_BOUNDARY_SOURCE_URL, MLIT_RAIL_LICENSE_URL, MLIT_RAIL_SOURCE_URL, resolveMlitRailRouteEndpointPlaces, type MlitRailDayRouteCandidate, type MlitRailNetwork, type MlitRailRouteCandidate } from "@/domain/mlit-rail"
import type { Locale } from "@/domain/labels"
import type { DayPlan, Place } from "@/domain/model"

type TripMatch = MlitRailDayRouteCandidate & { dayId: string; dayIndex: number; date: string }

type Props = {
  tripId: string
  scenarioId: string
  days: DayPlan[]
  places: Place[]
  locale: Locale
  immutable: boolean
  onApplyBatch: (references: { dayId: string; legId: string; target: MlitRailDayRouteCandidate["target"]; candidate: MlitRailRouteCandidate }[]) => { appliedKeys: string[]; failed: number }
}

const matchKey = (match: Pick<TripMatch, "dayId" | "target">) => `${match.dayId}:${match.target.kind}:${match.target.kind === "leg" ? match.target.legId : match.target.kind === "leg-segment" ? `${match.target.legId}:${match.target.segmentId}` : `${match.target.activityId}:${match.target.segmentId}`}`
const eligibleRailCount = (days: DayPlan[]) => days.reduce((count, day) => count
  + day.legs.reduce((total, leg) => total + leg.segments.filter((segment) => {
    const mode = segment.mode === "unknown" ? leg.mode : segment.mode
    return mode === "rail" || mode === "metro"
  }).length, 0)
  + day.activities.filter((activity) => activity.status !== "skipped").reduce((total, activity) => total + (activity.segments ?? []).filter((segment) => segment.mode === "rail" || segment.mode === "metro").length, 0), 0)
const candidateCache = new WeakMap<MlitRailNetwork, Map<string, TripMatch[]>>()

function tripMatchInputKey(days: DayPlan[], places: Place[]) {
  return JSON.stringify({
    places: places.map((place) => [place.id, place.name, place.localName ?? null]),
    days: days.map((day) => [
      day.id,
      day.date,
      day.legs.map((leg) => {
        const endpoints = resolveMlitRailRouteEndpointPlaces(day, leg, places)
        return [leg.id, leg.mode, leg.fromActivityId, leg.toActivityId, leg.segments.map((segment) => [segment.id, segment.mode === "unknown" ? leg.mode : segment.mode, segment.fromPlaceId, segment.toPlaceId, segment.boardAt, segment.exitAt, endpoints?.origin.id ?? null, endpoints?.destination.id ?? null])]
      }),
      day.activities.map((activity) => [activity.id, activity.status, activity.kind, activity.placeId ?? null, activity.transport?.mode ?? null, activity.transport?.fromPlaceId ?? null, activity.transport?.toPlaceId ?? null, (activity.segments ?? []).map((segment) => [segment.id, segment.mode, segment.fromPlaceId ?? null, segment.toPlaceId ?? null, segment.boardAt, segment.exitAt, Boolean(segment.geometry?.length)])]),
    ]),
  })
}

function findTripRailCandidates(network: MlitRailNetwork, days: DayPlan[], places: Place[]): TripMatch[] {
  const key = tripMatchInputKey(days, places)
  let cache = candidateCache.get(network)
  if (!cache) {
    cache = new Map()
    candidateCache.set(network, cache)
  }
  const cached = cache.get(key)
  if (cached) return cached
  const matches = days.flatMap((day, dayIndex) =>
    findMlitRailDayRouteCandidates(network, day, places).map((match) => ({ ...match, dayId: day.id, dayIndex, date: day.date })),
  )
  if (cache.size >= 8) cache.delete(cache.keys().next().value as string)
  cache.set(key, matches)
  return matches
}

function hasReference(days: DayPlan[], match: TripMatch) {
  const day = days.find((item) => item.id === match.dayId)
  const target = match.target
  if (target.kind === "leg") return day?.legs.find((leg) => leg.id === target.legId)?.segments.some((segment) => Boolean(segment.geometry && segment.geometry.length > 1)) ?? false
  if (target.kind === "leg-segment") return Boolean(day?.legs.find((leg) => leg.id === target.legId)?.segments.find((segment) => segment.id === target.segmentId)?.geometry?.length)
  return Boolean(day?.activities.find((activity) => activity.id === target.activityId)?.segments?.find((segment) => segment.id === target.segmentId)?.geometry?.length)
}

function uniqueUnappliedMatches(matches: TripMatch[], days: DayPlan[], applied: string[]) {
  const counts = new Map<string, number>()
  for (const match of matches) counts.set(matchKey(match), (counts.get(matchKey(match)) ?? 0) + 1)
  return matches.filter((match) => counts.get(matchKey(match)) === 1 && !hasReference(days, match) && !applied.includes(matchKey(match)))
}

export function MlitRailDayReview({ tripId, scenarioId, days, places, locale, immutable, onApplyBatch }: Props) {
  const contentId = useId()
  const railCount = eligibleRailCount(days)
  const [expanded, setExpanded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [network, setNetwork] = useState<MlitRailNetwork | null>(null)
  const [error, setError] = useState("")
  const [applied, setApplied] = useState<string[]>([])
  const [lastBatch, setLastBatch] = useState<number | null>(null)
  const requestVersion = useRef(0)
  const activeRequest = useRef<number | null>(null)
  const inputKey = `${tripId}\u001f${scenarioId}\u001f${tripMatchInputKey(days, places)}`
  const inputKeyRef = useRef(inputKey)
  useLayoutEffect(() => {
    if (inputKeyRef.current === inputKey) return
    inputKeyRef.current = inputKey
    requestVersion.current += 1
  }, [inputKey])
  const matches = useMemo(() => network ? findTripRailCandidates(network, days, places) : null, [days, network, places])
  const candidateCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const match of matches ?? []) counts.set(matchKey(match), (counts.get(matchKey(match)) ?? 0) + 1)
    return counts
  }, [matches])

  const unappliedUniqueMatches = useMemo(() => uniqueUnappliedMatches(matches ?? [], days, applied), [applied, days, matches])

  if (!railCount) return null

  const open = async () => {
    if (expanded) {
      requestVersion.current += 1
      activeRequest.current = null
      setLoading(false)
      setExpanded(false)
      return
    }
    const request = ++requestVersion.current
    activeRequest.current = request
    const requestedInputKey = inputKey
    setExpanded(true)
    setLoading(true)
    setError("")
    try {
      const resolvedNetwork = network ?? await loadMlitHokkaidoRailNetwork()
      if (request !== requestVersion.current || requestedInputKey !== inputKeyRef.current) return
      if (!network) setNetwork(resolvedNetwork)
      const tripMatches = findTripRailCandidates(resolvedNetwork, days, places)
      const uniqueMatches = uniqueUnappliedMatches(tripMatches, days, applied)
      if (!uniqueMatches.length) return
      const result = onApplyBatch(uniqueMatches.map(({ dayId, legId, target, candidate }) => ({ dayId, legId, target, candidate })))
      setApplied((current) => [...new Set([...current, ...result.appliedKeys])])
      setLastBatch(result.appliedKeys.length)
      if (result.failed) setError(locale === "ko" ? `고유 선로 참조 ${result.appliedKeys.length}개를 추가했고 ${result.failed}개는 시나리오에 반영하지 못했습니다.` : `Added ${result.appliedKeys.length} unique corridor references; ${result.failed} could not be applied to the current scenario.`)
      else if (!result.appliedKeys.length) setError(locale === "ko" ? "고유 선로 참조를 현재 시나리오에 반영하지 못했습니다." : "Unique corridor matches could not be applied to the current plan.")
    } catch (caught) {
      if (request === requestVersion.current && requestedInputKey === inputKeyRef.current) setError(caught instanceof Error ? caught.message : locale === "ko" ? "철도 자료를 불러오지 못했습니다." : "Rail references could not be loaded.")
    } finally {
      if (activeRequest.current === request) {
        activeRequest.current = null
        setLoading(false)
      }
    }
  }

  const applyBatch = () => {
    setError("")
    const result = onApplyBatch(unappliedUniqueMatches.map(({ dayId, legId, target, candidate }) => ({ dayId, legId, target, candidate })))
    setApplied((current) => [...new Set([...current, ...result.appliedKeys])])
    setLastBatch(result.appliedKeys.length)
    if (result.failed) setError(locale === "ko" ? `고유 선로 참조 ${result.appliedKeys.length}개를 추가했고 ${result.failed}개는 시나리오에 반영하지 못했습니다.` : `Added ${result.appliedKeys.length} unique corridor references; ${result.failed} could not be applied to the current scenario.`)
    else if (result.appliedKeys.length === 0) setError(locale === "ko" ? "추가할 새 고유 선로 참조가 없습니다." : "There are no new unique corridor references to add.")
  }

  const matchCountCopy = matches === null
    ? `${railCount} ${locale === "ko" ? "개 철도·지하철 연결 · 전체 일정" : railCount === 1 ? "rail or subway connection · trip-wide" : "rail or subway connections · trip-wide"}`
    : locale === "ko" ? `정확히 일치한 선로 ${matches.length}개 · 전체 일정` : `${matches.length} exact corridor ${matches.length === 1 ? "match" : "matches"} · trip-wide`
  const uniquelyMatchedCount = [...candidateCounts.values()].filter((count) => count === 1).length

  return <section className="mlit-day-review" data-testid="mlit-day-review">
    <Button type="button" variant="ghost" className="mlit-day-review-toggle" aria-expanded={expanded} aria-controls={contentId} onClick={() => void open()}>
      <span className="mlit-day-review-label">{locale === "ko" ? "고유 공식 철도 경로 찾기 · 전체 일정" : "Find unique official rail corridors · all days"}</span>
      <span className="mlit-day-review-count">{loading ? (locale === "ko" ? "이 기기에서 대조 중…" : "Matching on this device…") : matchCountCopy}</span>
    </Button>
    <span className="visually-hidden" role="status" aria-live="polite">{matchCountCopy}</span>
    <div id={contentId} className="mlit-day-review-content" hidden={!expanded}>
      <p className="mlit-day-review-note">{locale === "ko" ? "고유한 역·노선 일치는 작업 일정에 자동 추가됩니다. 후보가 여러 개인 경로는 검토용으로 남깁니다. 선로 참조이며 운행·시각·접근 정보는 확인되지 않습니다." : "Unique station-and-line matches are added to the working plan automatically. Routes with multiple candidates stay for review. These are corridor references; service, times and access remain unknown."}</p>
      {loading && <p role="status">{locale === "ko" ? "공식 자료 확인 중…" : "Loading the local official dataset…"}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {matches?.length === 0 && <p className="mlit-day-review-empty" role="status">{locale === "ko" ? "정확히 일치하는 공식 선로가 없습니다. 경로를 추정하지 않았습니다." : "No exact official corridor match was found. No route was inferred."}</p>}
      {matches && matches.length > 0 && <>
        <div className="mlit-day-review-batch">
          <span>{locale === "ko" ? `고유 일치 ${uniquelyMatchedCount}개` : `${uniquelyMatchedCount} unique ${uniquelyMatchedCount === 1 ? "match" : "matches"}`}</span>
          <Button type="button" size="sm" variant="outline" disabled={!unappliedUniqueMatches.length} onClick={applyBatch}>
            {lastBatch !== null && applied.length > 0
              ? locale === "ko" ? `${lastBatch}개 선로 참조 추가됨` : `${lastBatch} ${lastBatch === 1 ? "corridor" : "corridors"} added`
              : immutable
                ? locale === "ko" ? `시나리오 만들기 · ${unappliedUniqueMatches.length}개 추가` : `Start a working plan · add ${unappliedUniqueMatches.length}`
                : locale === "ko" ? `${unappliedUniqueMatches.length}개 고유 참조 추가` : `Add ${unappliedUniqueMatches.length} unique ${unappliedUniqueMatches.length === 1 ? "reference" : "references"}`}
          </Button>
        </div>
        <ul className="mlit-day-review-list">
          {matches.map((match) => {
            const key = matchKey(match)
            const referenceExists = hasReference(days, match)
            const isAmbiguous = candidateCounts.get(key) !== 1
            const isApplied = referenceExists || applied.includes(key)
            const stateLabel = isApplied
              ? (locale === "ko" ? "참조 추가됨" : "Reference added")
              : isAmbiguous
                ? (locale === "ko" ? `후보 ${candidateCounts.get(key)}개 · 검토 필요` : `${candidateCounts.get(key)} candidates · review needed`)
                : (locale === "ko" ? "고유 일치" : "Unique match")
            return <li className="mlit-day-review-row" data-day-index={match.dayIndex + 1} data-leg-id={match.legId} data-route-target={match.target.kind} key={`${key}:${match.candidate.id}`}>
              <div className="mlit-day-review-route">
                <strong><span className="mlit-day-review-day">{locale === "ko" ? `${match.dayIndex + 1}일` : `Day ${match.dayIndex + 1}`} · {match.legLabel || match.candidate.routeName}</span>{match.candidate.routeName}</strong>
                <span>{match.originName} → {match.destinationName}</span>
                <small>{match.candidate.operatorName} · {match.candidate.distanceKm.toFixed(1)} km corridor · {stateLabel}</small>
              </div>
              {isAmbiguous && <span className="mlit-day-review-review-only">{locale === "ko" ? "자동 추가 안 함" : "Review only"}</span>}
            </li>
          })}
        </ul>
        {matches.some((match) => candidateCounts.get(matchKey(match)) !== 1) && <p className="mlit-day-review-empty">{locale === "ko" ? "후보가 여러 개인 연결은 자동 적용하지 않았습니다." : "Connections with multiple candidate corridors were left for review."}</p>}
      </>}
      <p className="mlit-day-review-attribution"><a href={MLIT_RAIL_SOURCE_URL} target="_blank" rel="noopener noreferrer">MLIT Railway data · N02-25</a> · <a href={MLIT_HOKKAIDO_BOUNDARY_SOURCE_URL} target="_blank" rel="noopener noreferrer">Hokkaido region · N03-2026</a> · <a href={MLIT_RAIL_LICENSE_URL} target="_blank" rel="noopener noreferrer">CC BY 4.0</a> · {locale === "ko" ? "선로 기준 2025-12-31 · 행정구역 기준 2026-01-01" : "Rail data through 2025-12-31 · administrative areas through 2026-01-01"}</p>
    </div>
  </section>
}
