import { useState } from "react"
import { Button } from "@/components/ui/button"
import { findMlitRailRouteCandidates, loadMlitHokkaidoRailNetwork, MLIT_HOKKAIDO_BOUNDARY_SOURCE_URL, type MlitRailMatch, type MlitRailRouteCandidate } from "@/domain/mlit-rail"
import type { TransportMode } from "@/domain/model"
import type { Locale } from "@/domain/labels"

type Props = {
  originName: string | null | undefined
  destinationName: string | null | undefined
  endpointPairs?: { originName: string | null; destinationName: string | null }[]
  mode: TransportMode
  locale: Locale
  onApply: (candidate: MlitRailRouteCandidate) => boolean
}

const reasonCopy = (reason: Extract<MlitRailMatch, { status: "none" }>["reason"], locale: Locale) => {
  if (reason === "unsupported-mode") return locale === "ko" ? "철도와 지하철 경로만 대조합니다." : "Only rail and subway legs are matched here."
  if (reason === "station-name-unknown") return locale === "ko" ? "정확한 역 이름을 찾지 못했습니다. 추정 경로는 만들지 않았습니다." : "An exact station name was not found. No route was inferred."
  if (reason === "no-shared-line") return locale === "ko" ? "두 역이 같은 공식 노선으로 연결되지 않습니다." : "No shared official line connects these station names."
  return locale === "ko" ? "공식 선로 데이터에서 연결된 경로를 찾지 못했습니다." : "No connected corridor was found in the official rail data."
}

export function MlitRailReference({ originName, destinationName, endpointPairs, mode, locale, onApply }: Props) {
  const [expanded, setExpanded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [match, setMatch] = useState<MlitRailMatch | null>(null)
  const [error, setError] = useState("")
  const [appliedId, setAppliedId] = useState("")

  const openMatcher = async () => {
    setExpanded((value) => !value)
    if (match || loading) return
    setLoading(true)
    setError("")
    try {
      const network = await loadMlitHokkaidoRailNetwork()
      const pairs = endpointPairs?.length ? endpointPairs : [{ originName, destinationName }]
      let result: MlitRailMatch = { status: "none", reason: "station-name-unknown" }
      for (const pair of pairs) {
        if (!pair.originName || !pair.destinationName) continue
        result = findMlitRailRouteCandidates(network, pair.originName, pair.destinationName, mode)
        if (result.status === "matched" || result.reason !== "station-name-unknown") break
      }
      setMatch(result)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : locale === "ko" ? "철도 데이터를 불러오지 못했습니다." : "Rail data could not be loaded.")
    } finally {
      setLoading(false)
    }
  }

  const applyCandidate = (candidate: MlitRailRouteCandidate) => {
    if (onApply(candidate)) setAppliedId(candidate.id)
    else setError(locale === "ko" ? "시나리오 경로를 저장하지 못했습니다." : "The corridor could not be saved to this scenario.")
  }

  return <section className="mlit-rail-reference" aria-label={locale === "ko" ? "공식 철도 지도 대조" : "Official rail map match"}>
    <Button type="button" size="sm" variant="outline" aria-expanded={expanded} onClick={openMatcher} disabled={loading}>
      {loading ? (locale === "ko" ? "이 기기에서 확인 중…" : "Checking on this device…") : locale === "ko" ? "공식 철도 지도 대조" : "Match official rail map"}
    </Button>
    {expanded && <div className="mlit-rail-results">
      <p className="mlit-rail-boundary">{locale === "ko" ? "기기 내 MLIT 2025 선로 자료를 Hokkaido N03-2026 행정구역에 맞춰 가공했습니다. 역 이름만 대조하며 좌표는 전송하지 않습니다." : "Local MLIT 2025 rail geometry, filtered to Hokkaido with N03-2026 administrative areas. Matches station names only; no coordinates are sent."}</p>
      {loading && <p role="status">{locale === "ko" ? "역과 노선 확인 중…" : "Matching station names and lines…"}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {match?.status === "none" && <p className="mlit-rail-empty" role="status">{reasonCopy(match.reason, locale)}</p>}
      {match?.status === "matched" && match.candidates.map((candidate) => <article className="mlit-rail-candidate" key={candidate.id}>
        <div className="mlit-rail-candidate-head"><strong>{candidate.routeName}</strong><span>{candidate.distanceKm.toFixed(1)} km · {locale === "ko" ? "선로 거리" : "network length"}</span></div>
        <p>{candidate.operatorName} · {candidate.originName} → {candidate.destinationName}</p>
        <small>{locale === "ko" ? "출발·도착 시각, 소요 시간, 플랫폼, 운행 및 가족 접근 정책은 미확인입니다." : "Departure, arrival, duration, platform, service, and family access remain unknown."}</small>
        {appliedId === candidate.id
          ? <p className="mlit-rail-applied" role="status">{locale === "ko" ? "이 시나리오에 선로 참조를 추가했습니다." : "Corridor reference added to this scenario."}</p>
          : <Button type="button" size="sm" onClick={() => applyCandidate(candidate)}>{locale === "ko" ? "이 선로 참조 적용" : "Use this corridor reference"}</Button>}
      </article>)}
      <p className="mlit-rail-attribution"><a href="https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-2025.html" target="_blank" rel="noopener noreferrer">National Land Numerical Information Railway data · N02-25</a> · <a href={MLIT_HOKKAIDO_BOUNDARY_SOURCE_URL} target="_blank" rel="noopener noreferrer">Administrative areas · N03-2026</a> · <a href="https://nlftp.mlit.go.jp/ksj/other/agreement.html" target="_blank" rel="noopener noreferrer">CC BY 4.0 ↗</a> · {locale === "ko" ? "선로 기준 2025-12-31 · 행정구역 기준 2026-01-01 · Fieldtrip 가공" : "Rail data through 2025-12-31 · administrative areas through 2026-01-01 · filtered and processed by Fieldtrip"}</p>
    </div>}
  </section>
}
