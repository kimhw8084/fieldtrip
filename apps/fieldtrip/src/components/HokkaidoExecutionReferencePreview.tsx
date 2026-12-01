import { ChevronDown } from "lucide-react"
import type { Locale } from "@/domain/labels"
import {
  executionRouteGeometryNote,
  parseHokkaidoExecutionReference,
} from "@/domain/hokkaido-execution-reference"

type Props = {
  fileName: string
  rawText: string
  locale: Locale
  query: string
}

const labels: Record<string, [string, string]> = {
  slot_id: ["Action reference", "작업 참조"],
  id: ["Source route reference", "출처 경로 참조"],
  date: ["Target date", "목표 날짜"],
  window: ["Time window", "시간 범위"],
  target: ["Booking target", "예약 대상"],
  deadline: ["Deadline", "마감"],
  source: ["Source", "출처"],
  question_ja: ["Operator question", "운영사 질문"],
  fallback: ["Fallback", "대안"],
  cutoff: ["Cutoff", "마감 기준"],
  state: ["Source state", "출처 상태"],
  day: ["Day reference", "일자 참조"],
  row: ["Row reference", "행 참조"],
  activity: ["Activity reference", "활동 참조"],
  planned_mode: ["Planned mode", "계획 이동 수단"],
  origin: ["From", "출발"],
  destination: ["To", "도착"],
  origin_lat: ["Origin latitude", "출발 위도"],
  origin_lon: ["Origin longitude", "출발 경도"],
  dest_lat: ["Destination latitude", "도착 위도"],
  dest_lon: ["Destination longitude", "도착 경도"],
  quality: ["Source quality notes", "출처 품질 메모"],
  origin_source: ["Origin coordinate source", "출발 좌표 출처"],
  destination_source: ["Destination coordinate source", "도착 좌표 출처"],
  v1669_origin_lat: ["Prior origin latitude", "이전 출발 위도"],
  v1669_origin_lon: ["Prior origin longitude", "이전 출발 경도"],
  v1669_origin_source: ["Prior origin source", "이전 출발 출처"],
  v1669_origin_quality: ["Prior origin quality", "이전 출발 품질"],
  v1669_dest_lat: ["Prior destination latitude", "이전 도착 위도"],
  v1669_dest_lon: ["Prior destination longitude", "이전 도착 경도"],
  v1669_dest_source: ["Prior destination source", "이전 도착 출처"],
  v1669_dest_quality: ["Prior destination quality", "이전 도착 품질"],
  v1671_fact: ["Source finding", "출처 확인 내용"],
  v1671_source: ["Source marker", "출처 표시"],
  v1671_scope: ["Scope and limits", "범위와 제한"],
  v1671_geometry: ["Geometry field", "경로 선형 필드"],
  v1671_travel_date: ["Travel date in source", "출처의 여행 날짜"],
}

function displayLabel(field: string, locale: Locale) {
  return labels[field]?.[locale === "ko" ? 1 : 0] ?? field
}

function bookingStateLabel(value: string, locale: Locale) {
  if (value.trim().toLocaleUpperCase() === "NOT_SENT_NOT_CONFIRMED") {
    return locale === "ko" ? "미전송 · 미확정" : "Not sent · not confirmed"
  }
  return value
}

function geometryStateLabel(value: string, locale: Locale) {
  if (["no", "none", "false"].includes(value.trim().toLocaleLowerCase())) {
    return locale === "ko" ? "경로 선형 없음" : "No route geometry"
  }
  return value
}

function rowTitle(row: Record<string, string>, kind: "booking-actions" | "route-checks" | "endpoint-candidates", index: number) {
  if (kind === "booking-actions") return row.target || row.slot_id || `Action ${index + 1}`
  if (kind === "endpoint-candidates") return [row.origin, row.destination].filter(Boolean).join(" → ") || row.id || `Endpoint pair ${index + 1}`
  return row.activity || [row.origin, row.destination].filter(Boolean).join(" → ") || `Route check ${index + 1}`
}

function searchText(row: Record<string, string>) {
  return Object.values(row).join(" ").toLocaleLowerCase()
}

export function HokkaidoExecutionReferencePreview({ fileName, rawText, locale, query }: Props) {
  const preview = parseHokkaidoExecutionReference(fileName, rawText)
  if (!preview) return null

  const korean = locale === "ko"
  const needle = query.trim().toLocaleLowerCase()
  const visibleRows = preview.rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => !needle || searchText(row).includes(needle))
  const isBookingActions = preview.kind === "booking-actions"
  const isEndpointCandidates = preview.kind === "endpoint-candidates"
  const geometryNote = preview.kind === "route-checks" ? executionRouteGeometryNote(preview.rows) : null

  return (
    <section
      className="hokkaido-execution-preview"
      aria-label={korean ? "홋카이도 실행 자료" : "Hokkaido execution reference"}
      data-testid={`hokkaido-execution-preview-${preview.kind}`}
    >
      <aside className="execution-reference-caveat">
        <strong>
          {isBookingActions
            ? korean ? "예약 전 작업 · 계획에 미적용" : "Booking actions · not applied"
            : isEndpointCandidates
              ? korean ? "종점 좌표 후보 · 지도에 미적용" : "Endpoint candidates · not applied to the map"
              : korean ? "경로 확인 · 일정에 미적용" : "Route checks · not applied"}
        </strong>
        <p>
          {preview.rows.length} {korean ? "개 원본 행" : "source rows"} · {korean ? "일정에 미적용" : "not linked to the active plan"}
        </p>
        <p>
          {isBookingActions
            ? korean
              ? "원본 작업만 보관합니다. Fieldtrip 예약과 확인 상태는 바뀌지 않았습니다."
              : "Source actions are preserved. Fieldtrip bookings and confirmation states are unchanged."
            : isEndpointCandidates
              ? korean
                ? "출처 좌표와 품질 메모만 보관합니다. 장소 핀, 출입구, 경로 선형은 바뀌지 않았습니다."
                : "Source coordinates and quality notes are preserved. Place pins, entrances, and route lines are unchanged."
              : korean
                ? "원본 경로 메모만 보관합니다. 일정, 시간, 지도 선형은 바뀌지 않았습니다."
                : "Source route notes are preserved. The plan, times, and map geometry are unchanged."}
        </p>
        {geometryNote && (
          <p>
            {geometryNote === "none"
              ? korean
                ? "이 릴리스의 경로 선형 필드는 모두 없음으로 표시됩니다. 지도 경로를 추가하지 않았습니다."
                : "Every geometry field in this release says no geometry. No map lines were added."
              : korean
                ? "경로 선형 값은 출처 기록에만 남아 있습니다. 지도에 적용하지 않았습니다."
                : "Geometry values remain source text only. None have been applied to the map."}
          </p>
        )}
      </aside>

      <ol className="execution-reference-list" aria-label={korean ? "출처 행" : "Source rows"}>
        {visibleRows.map(({ row, index }) => {
          const secondary = isBookingActions
            ? [row.date, row.window, row.state && bookingStateLabel(row.state, locale)].filter(Boolean).join(" · ")
            : isEndpointCandidates
              ? [row.id, korean ? "종점 후보" : "endpoint candidates"].filter(Boolean).join(" · ")
              : [row.day && `${korean ? "일자" : "Day"} ${row.day}`, row.planned_mode, row.v1671_geometry && geometryStateLabel(row.v1671_geometry, locale)].filter(Boolean).join(" · ")
          const detailFields = isBookingActions
            ? ["slot_id", "date", "window", "deadline", "source", "question_ja", "fallback", "cutoff", "state"]
            : isEndpointCandidates
              ? Object.keys(row).filter((field) => field !== "id")
              : ["origin", "destination", "planned_mode", "v1671_fact", "v1671_source", "v1671_scope", "v1671_geometry", "v1671_travel_date"]

          return (
            <li key={`${row.slot_id ?? row.day ?? "source"}-${row.row ?? index}`}>
              <details className="execution-reference-row">
                <summary>
                  <span className="execution-reference-title">
                    <strong>{rowTitle(row, preview.kind, index)}</strong>
                    {secondary && <small>{secondary}</small>}
                  </span>
                  <span className="execution-reference-index">{String(index + 1).padStart(2, "0")}</span>
                  <ChevronDown size={15} aria-hidden="true" />
                </summary>
                <dl className="execution-reference-fields">
                  {detailFields.filter((field) => row[field]).map((field) => (
                    <div key={field}>
                      <dt>{displayLabel(field, locale)}</dt>
                      <dd>{row[field]}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            </li>
          )
        })}
      </ol>
      {!visibleRows.length && <p className="route-source-empty">{korean ? "검색어와 일치하는 행이 없습니다." : "No source rows match this search."}</p>}
      <details className="execution-reference-preview-original">
        <summary>{korean ? "가공하지 않은 CSV 보기" : "View original CSV"}</summary>
        <pre>{rawText}</pre>
      </details>
    </section>
  )
}
