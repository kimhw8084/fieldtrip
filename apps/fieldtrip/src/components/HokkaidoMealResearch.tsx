import { ChevronDown, ExternalLink } from "lucide-react"
import { parseHokkaidoMealResearch, type HokkaidoMealCandidate, type HokkaidoMealSlot } from "@/domain/hokkaido-meal-research"
import type { Locale } from "@/domain/labels"

type ResearchFile = { file: string; payload: unknown }

function statusLabel(status: string, locale: Locale) {
  if (locale === "ko") {
    if (status.includes("TAKEAWAY_ONLY")) return "포장 위주"
    if (status.startsWith("DEFERRED")) return "보류"
    if (status.startsWith("HOLD_")) return "확인 전 보류"
    if (status.startsWith("REPLAN_")) return "재계획 필요"
    if (status.startsWith("CONDITIONAL_")) return "조건부 후보"
    if (status.startsWith("CANDIDATE_")) return "사전 확인 필요"
    return "출처 상태 미확인"
  }
  if (status.includes("TAKEAWAY_ONLY")) return "Takeaway first"
  if (status.startsWith("DEFERRED")) return "Deferred"
  if (status.startsWith("HOLD_")) return "Hold for verification"
  if (status.startsWith("REPLAN_")) return "Replan required"
  if (status.startsWith("CONDITIONAL_")) return "Conditional option"
  if (status.startsWith("CANDIDATE_")) return "Confirm before use"
  return "Source status unknown"
}

function formatDate(date: string | null, locale: Locale) {
  if (!date) return locale === "ko" ? "날짜 미확인" : "Date not confirmed"
  return new Intl.DateTimeFormat(locale === "ko" ? "ko-KR" : "en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`))
}

function candidateText(candidate: HokkaidoMealCandidate) {
  return [candidate.name, candidate.status, candidate.signature, candidate.family, candidate.hours, candidate.approach, candidate.tradeoff, candidate.note, candidate.why, candidate.reviewStatus, candidate.routeStatus, ...candidate.menuNotes.map((menu) => `${menu.item} ${menu.condition ?? ""}`)].filter(Boolean).join(" ").toLocaleLowerCase()
}

function matchesQuery(slot: HokkaidoMealSlot, query: string) {
  if (!query) return { slotMatches: true, candidates: slot.candidates }
  const slotText = [slot.label, slot.area, slot.date, slot.time, slot.slot, slot.mealType, slot.gate, ...slot.blocked.flatMap((item) => [item.name, item.reason])].filter(Boolean).join(" ").toLocaleLowerCase()
  if (slotText.includes(query)) return { slotMatches: true, candidates: slot.candidates }
  const candidates = slot.candidates.filter((candidate) => candidateText(candidate).includes(query))
  return { slotMatches: candidates.length > 0, candidates }
}

function sourceLabel(url: string, locale: Locale) {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "")
    if (host.includes("google.com") && new URL(url).pathname.startsWith("/maps")) return locale === "ko" ? "Google 지도 경로" : "Google Maps directions"
    return `${locale === "ko" ? "출처" : "Source"} · ${host}`
  } catch {
    return locale === "ko" ? "출처 열기" : "Open source"
  }
}

function ResearchText({ value, locale }: { value: string; locale: Locale }) {
  const parts = value.split(/(https:\/\/[^\s<>"']+)/g)
  return <>{parts.map((part, index) => {
    if (!part.startsWith("https://")) return part
    const trailing = part.match(/[),.;!?…]+$/)?.[0] ?? ""
    const candidateUrl = trailing ? part.slice(0, -trailing.length) : part
    try {
      const url = new URL(candidateUrl)
      if (url.username || url.password) return part
      return <span key={index}><a href={url.href} target="_blank" rel="noopener noreferrer">{sourceLabel(url.href, locale)} <ExternalLink size={11} aria-hidden="true" /></a>{trailing}</span>
    } catch {
      return part
    }
  })}</>
}

function MealCandidateRow({ candidate, locale }: { candidate: HokkaidoMealCandidate; locale: Locale }) {
  const sources = [...new Set([...candidate.sourceUrls, ...candidate.menuNotes.map((item) => item.sourceUrl).filter((url): url is string => url !== null), candidate.reviewUrl].filter((url): url is string => url !== null))]
  const facts: [string, string | null][] = locale === "ko"
    ? [["운영 메모", candidate.hours], ["아이 동반", candidate.family], ["접근", candidate.approach], ["주의·절충", candidate.tradeoff], ["경로 상태", candidate.routeStatus], ["검토 메모", candidate.reviewStatus], ["추가 메모", candidate.note], ["선정 이유", candidate.why]]
    : [["Hours note", candidate.hours], ["With children", candidate.family], ["Approach", candidate.approach], ["Tradeoff", candidate.tradeoff], ["Route status", candidate.routeStatus], ["Review note", candidate.reviewStatus], ["Source note", candidate.note], ["Why considered", candidate.why]]
  const primaryFacts = facts.slice(0, 5).filter(([, value]) => value)
  const referenceFacts = facts.slice(5).filter(([, value]) => value)
  const referenceCount = referenceFacts.length + candidate.menuNotes.length + sources.length + Number(Boolean(candidate.mapUrl))
  return <details className="hokkaido-meal-option">
    <summary>
      <span className="hokkaido-meal-option-name">{candidate.name}</span>
      <span className="hokkaido-meal-status">{statusLabel(candidate.status, locale)}</span>
      {candidate.signature && <small>{candidate.signature}</small>}
      <ChevronDown size={14} aria-hidden="true" />
    </summary>
    <div className="hokkaido-meal-option-body">
      {primaryFacts.map(([label, value]) => <p key={label}><strong>{label}</strong><span><ResearchText value={value!} locale={locale} /></span></p>)}
      {referenceCount > 0 && <details className="hokkaido-meal-references">
        <summary>
          <span>{locale === "ko" ? "출처·검토 자료" : "Sources & review notes"}</span>
          <small>{referenceCount}</small>
          <ChevronDown size={13} aria-hidden="true" />
        </summary>
        <div className="hokkaido-meal-reference-body">
          {referenceFacts.map(([label, value]) => <p key={label}><strong>{label}</strong><span><ResearchText value={value!} locale={locale} /></span></p>)}
          {candidate.menuNotes.length > 0 && <div className="hokkaido-meal-menus">
        <strong>{locale === "ko" ? "메뉴·가격 출처 메모" : "Menu and price source notes"}</strong>
        {candidate.menuNotes.slice(0, 4).map((menu, index) => <p key={`${menu.item}:${index}`}>
          <span>{menu.item}{menu.yen !== null ? ` · ¥${new Intl.NumberFormat(locale === "ko" ? "ko-KR" : "en-US").format(menu.yen)}` : ""}{menu.condition ? ` · ${menu.condition}` : ""}</span>
          {menu.sourceUrl && <a href={menu.sourceUrl} target="_blank" rel="noopener noreferrer" aria-label={`${sourceLabel(menu.sourceUrl, locale)} — ${menu.item}`}><ExternalLink size={13} aria-hidden="true" /></a>}
        </p>)}
        <small>{locale === "ko" ? "출처에 적힌 관찰값입니다. 날짜·재고·현재 가격을 보장하지 않으므로 방문 전에 다시 확인하세요." : "Values transcribed from sources; date, availability and current price are not guaranteed. Recheck before visiting."}</small>
          </div>}
          {sources.length > 0 && <div className="hokkaido-meal-sources" aria-label={locale === "ko" ? "출처 링크" : "Source links"}>
        {sources.map((url) => <a href={url} key={url} target="_blank" rel="noopener noreferrer">{sourceLabel(url, locale)} <ExternalLink size={12} aria-hidden="true" /></a>)}
          </div>}
          {candidate.mapUrl && <a className="hokkaido-meal-map-link" href={candidate.mapUrl} target="_blank" rel="noopener noreferrer">{locale === "ko" ? "지도 검색 출처 열기" : "Open map listing reference"} <ExternalLink size={12} aria-hidden="true" /></a>}
        </div>
      </details>}
    </div>
  </details>
}

export function HokkaidoMealResearch({ files, locale, query }: { files: ResearchFile[]; locale: Locale; query: string }) {
  const dossierFile = [...files].reverse().find((file) => file.file.endsWith("v1622/meal_dossier.json"))
  const research = parseHokkaidoMealResearch(dossierFile?.payload)
  if (!research) return null
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const visibleSlots = research.slots.flatMap((slot) => {
    const match = matchesQuery(slot, normalizedQuery)
    return match.slotMatches ? [{ slot, candidates: match.candidates }] : []
  })
  return <section className="tool-section hokkaido-meal-research" data-testid="hokkaido-meal-research" aria-label={locale === "ko" ? "홋카이도 식사 조사" : "Hokkaido meal research"}>
    <div className="source-library-heading">
      <h3>{locale === "ko" ? "식사·간식 조사" : "Meals & snacks"}</h3>
      <span data-testid="hokkaido-research-count">{research.slots.length} {locale === "ko" ? "개 시간대" : "time windows"}{research.sourceSlotCount > research.slots.length ? ` · ${research.sourceSlotCount} ${locale === "ko" ? "개 원본 기록" : "source records"}` : ""} · {research.candidateCount} {locale === "ko" ? "개 후보" : "options"}</span>
    </div>
    <p className="hokkaido-research-caveat">{locale === "ko"
      ? `조사 자료 · 출처 연결 ${research.sourceLinkedCandidateCount}/${research.candidateCount}개 · 일정에는 포함되지 않습니다. 방문일 영업시간·좌석·유아 정책·경로·가격은 원문에서 다시 확인하세요.`
      : `Research source · ${research.sourceLinkedCandidateCount}/${research.candidateCount} options link to sources · not on the itinerary. Recheck visit-date hours, seating, infant policies, routes and prices at the source.`}</p>
    <div className="hokkaido-meal-slots">
      {visibleSlots.map(({ slot, candidates }) => <details className="hokkaido-meal-slot" key={slot.id}>
        <summary>
          <span className="hokkaido-meal-slot-title"><strong>{slot.label}</strong><small>{formatDate(slot.date, locale)}{slot.time ? ` · ${slot.time}` : ""}{slot.area ? ` · ${slot.area}` : ""}{slot.sourceRecordCount > 1 ? ` · ${slot.sourceRecordCount} ${locale === "ko" ? "개 원본 기록" : "source records"}` : ""}</small></span>
          <span className="hokkaido-meal-slot-count">{candidates.length} {locale === "ko" ? "후보" : "options"}</span>
          <ChevronDown size={15} aria-hidden="true" />
        </summary>
        <div className="hokkaido-meal-slot-body">
          {slot.gate && <p className="hokkaido-meal-gate"><strong>{locale === "ko" ? "조건" : "Gate"}</strong>{slot.gate}</p>}
          {slot.blocked.length > 0 && <p className="hokkaido-meal-blocked"><strong>{locale === "ko" ? "제외·보류" : "Held or excluded"}</strong>{slot.blocked.map((item) => `${item.name}${item.reason ? ` — ${item.reason}` : ""}`).join(" · ")}</p>}
          <div className="hokkaido-meal-options">{candidates.map((candidate, index) => <MealCandidateRow key={`${candidate.id}:${index}`} candidate={candidate} locale={locale} />)}</div>
          {candidates.length === 0 && <p>{locale === "ko" ? "검색된 후보가 없습니다." : "No options match this search."}</p>}
        </div>
      </details>)}
      {visibleSlots.length === 0 && <p className="source-empty">{locale === "ko" ? "조사 시간대에 일치하는 항목이 없습니다." : "No research slots match this search."}</p>}
    </div>
  </section>
}
