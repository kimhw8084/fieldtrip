import { useId, useMemo, useState } from "react"
import { Button } from "@/components/ui/button"
import { findMlitRailDayRouteCandidates, loadMlitHokkaidoRailNetwork, MLIT_HOKKAIDO_BOUNDARY_SOURCE_URL, MLIT_RAIL_LICENSE_URL, MLIT_RAIL_SOURCE_URL, type MlitRailDayRouteCandidate, type MlitRailNetwork, type MlitRailRouteCandidate } from "@/domain/mlit-rail"
import type { Locale } from "@/domain/labels"
import type { DayPlan, Place } from "@/domain/model"

type Props = {
  day: DayPlan
  places: Place[]
  locale: Locale
  immutable: boolean
  onApply: (legId: string, candidate: MlitRailRouteCandidate) => boolean
}

const eligibleRailCount = (day: DayPlan) => day.legs.filter((leg) => (leg.mode === "rail" || leg.mode === "metro") && leg.segments.length === 1).length

export function MlitRailDayReview({ day, places, locale, immutable, onApply }: Props) {
  const contentId = useId()
  const railCount = eligibleRailCount(day)
  const [expanded, setExpanded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [network, setNetwork] = useState<MlitRailNetwork | null>(null)
  const [error, setError] = useState("")
  const [applied, setApplied] = useState<string[]>([])
  const matches = useMemo(() => network ? findMlitRailDayRouteCandidates(network, day, places) : null, [day, network, places])

  if (!railCount) return null

  const open = async () => {
    if (expanded) {
      setExpanded(false)
      return
    }
    setExpanded(true)
    if (network) {
      return
    }
    if (loading) return
    setLoading(true)
    setError("")
    try {
      const loaded = await loadMlitHokkaidoRailNetwork()
      setNetwork(loaded)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : locale === "ko" ? "철도 자료를 불러오지 못했습니다." : "Rail references could not be loaded.")
    } finally {
      setLoading(false)
    }
  }

  const hasReference = (match: MlitRailDayRouteCandidate) => day.legs
    .find((leg) => leg.id === match.legId)
    ?.segments.some((segment) => Boolean(segment.geometry && segment.geometry.length > 1)) ?? false

  const apply = (match: MlitRailDayRouteCandidate) => {
    if (hasReference(match) || applied.includes(match.legId)) return
    if (onApply(match.legId, match.candidate)) setApplied((current) => [...current, match.legId])
    else setError(locale === "ko" ? "시나리오에 경로 참조를 추가하지 못했습니다." : "The corridor reference could not be added to this scenario.")
  }

  const matchCountCopy = matches === null
    ? `${railCount} ${locale === "ko" ? "개 철도·지하철 연결" : railCount === 1 ? "rail or subway connection" : "rail or subway connections"}`
    : locale === "ko" ? `정확히 일치한 경로 ${matches.length}개` : `${matches.length} exact corridor ${matches.length === 1 ? "match" : "matches"}`

  return <section className="mlit-day-review" data-testid="mlit-day-review">
    <Button type="button" variant="ghost" className="mlit-day-review-toggle" aria-expanded={expanded} aria-controls={contentId} onClick={() => void open()}>
      <span className="mlit-day-review-label">{locale === "ko" ? "공식 철도 선로 대조" : "Check official rail corridors"}</span>
      <span className="mlit-day-review-count">{loading ? (locale === "ko" ? "이 기기에서 대조 중…" : "Matching on this device…") : matchCountCopy}</span>
    </Button>
    <span className="visually-hidden" role="status" aria-live="polite">{matchCountCopy}</span>
    <div id={contentId} className="mlit-day-review-content" hidden={!expanded}>
      <p className="mlit-day-review-note">{locale === "ko" ? "역·노선을 기기 안에서 정확히 대조합니다. 선로 참조이며 운행·시각·접근 정보는 확인되지 않습니다." : "Station and line names are matched on this device. These are corridor references; service, times and access remain unknown."}</p>
      {loading && <p role="status">{locale === "ko" ? "공식 자료 확인 중…" : "Loading the local official dataset…"}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {matches?.length === 0 && <p className="mlit-day-review-empty" role="status">{locale === "ko" ? "정확히 일치하는 공식 선로가 없습니다. 경로를 추정하지 않았습니다." : "No exact official corridor match was found. No route was inferred."}</p>}
      {matches && matches.length > 0 && <ul className="mlit-day-review-list">
        {matches.map((match) => {
          const referenceExists = hasReference(match)
          const appliedHere = applied.includes(match.legId) || day.legs.find((leg) => leg.id === match.legId)?.segments.some((segment) => segment.id === `mlit-rail-reference:${match.legId}`) === true
          const isApplied = referenceExists || appliedHere
          const actionLabel = appliedHere ? (locale === "ko" ? "선로 참조 추가됨" : "Added") : locale === "ko" ? "기존 경로 참조 있음" : "Route reference present"
          const addLabel = locale === "ko"
            ? immutable ? `시나리오를 만들고 ${match.candidate.routeName} 선로 참조 추가` : `시나리오에 ${match.candidate.routeName} 선로 참조 추가`
            : immutable ? `Start a working plan and add ${match.candidate.routeName} corridor reference` : `Add ${match.candidate.routeName} corridor reference to scenario`
          return <li className="mlit-day-review-row" data-leg-id={match.legId} key={`${match.legId}:${match.candidate.id}`}>
            <div className="mlit-day-review-route">
              <strong>{match.legLabel || match.candidate.routeName}</strong>
              <span>{match.originName} → {match.destinationName}</span>
              <small>{match.candidate.routeName} · {match.candidate.operatorName} · {match.candidate.distanceKm.toFixed(1)} km corridor</small>
            </div>
            <Button type="button" size="sm" variant="outline" disabled={isApplied} aria-label={isApplied
              ? `${match.candidate.routeName}: ${actionLabel}`
              : addLabel}
              onClick={() => apply(match)}>
              {isApplied ? actionLabel : immutable ? (locale === "ko" ? "시나리오 + 참조 추가" : "Start plan + add") : locale === "ko" ? "참조 추가" : "Add to scenario"}
            </Button>
          </li>
        })}
      </ul>}
      <p className="mlit-day-review-attribution"><a href={MLIT_RAIL_SOURCE_URL} target="_blank" rel="noopener noreferrer">MLIT Railway data · N02-25</a> · <a href={MLIT_HOKKAIDO_BOUNDARY_SOURCE_URL} target="_blank" rel="noopener noreferrer">Hokkaido region · N03-2026</a> · <a href={MLIT_RAIL_LICENSE_URL} target="_blank" rel="noopener noreferrer">CC BY 4.0</a> · {locale === "ko" ? "선로 기준 2025-12-31 · 행정구역 기준 2026-01-01" : "Rail data through 2025-12-31 · administrative areas through 2026-01-01"}</p>
    </div>
  </section>
}
