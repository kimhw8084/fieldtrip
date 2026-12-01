import type { Locale } from "@/domain/labels"
import type {
  RouteSourcePreviewData,
  RouteSourceRow,
} from "@/domain/route-source-preview"

type Props = {
  preview: RouteSourcePreviewData
  rawText: string
  locale: Locale
  query: string
}

function SourceLink({
  href,
  children,
}: {
  href: string | null
  children: string
}) {
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ) : null
}

function routeSearchText(row: RouteSourceRow) {
  return [
    row.title,
    row.timeLabel,
    row.origin,
    row.destination,
    row.modeLabel,
    row.travelModeLabel,
    row.plan,
    row.budget,
    row.notes,
  ]
    .join(" ")
    .toLocaleLowerCase()
}

export function RouteSourcePreview({ preview, rawText, locale, query }: Props) {
  const korean = locale === "ko"
  const routeCountLabel = korean
    ? `${preview.rows.length}개 경로 참고`
    : `${preview.rows.length} ${preview.rows.length === 1 ? "route reference" : "route references"}`
  const needle = query.trim().toLocaleLowerCase()
  const visibleRows = preview.rows
    .map((row, index) => ({ row, index }))
    .filter(({ row }) => !needle || routeSearchText(row).includes(needle))

  return (
    <div className="route-source-preview" data-testid="route-source-preview">
      <aside
        className="route-source-caveat"
        aria-label={korean ? "경로 자료의 한계" : "Route source limitations"}
      >
        <strong>
          {korean
            ? "일정과 분리된 경로 자료"
            : "Route source, separate from the plan"}
        </strong>
        <p>
          {korean
            ? `${routeCountLabel} · 날짜나 활동에 연결되지 않았고 일정은 변경되지 않았습니다.`
            : `${routeCountLabel} · not matched to a day or activity; your itinerary is unchanged.`}
        </p>
        <p>
          {preview.includesGeometry
            ? korean
              ? "경로 자료에 선형 필드가 있지만 지도 경로로 적용하지 않았습니다."
              : "Geometry fields appear in the source but have not been applied to the map."
            : korean
              ? "이 자료에는 경로 선형이 없습니다."
              : "No route geometry is included in these rows."}
        </p>
        <p>
          {preview.includesSourceDate
            ? korean
              ? "출처 날짜 표기가 있어도 최신성은 별도로 확인되지 않았습니다."
              : "A source date is present, but freshness has not been independently checked."
            : korean
              ? "출처 최신성은 알 수 없습니다."
              : "Source freshness is unknown."}
        </p>
      </aside>

      <ol
        className="route-source-list"
        aria-label={korean ? "출처 경로 목록" : "Routes listed in source"}
      >
        {visibleRows.map(({ row, index }) => (
          <li key={index}>
            <div className="route-source-heading">
              <span className="route-source-index">
                {String(index + 1).padStart(2, "0")}
              </span>
              <div>
                <h4>{row.title || `${row.origin} → ${row.destination}`}</h4>
                <p>
                  {row.origin} <span aria-hidden="true">→</span>{" "}
                  {row.destination}
                </p>
              </div>
            </div>
            {(row.timeLabel || row.modeLabel || row.travelModeLabel) && (
              <dl className="route-source-meta">
                {row.timeLabel && (
                  <div>
                    <dt>{korean ? "자료 시간 표기" : "Time label"}</dt>
                    <dd>{row.timeLabel}</dd>
                  </div>
                )}
                {row.modeLabel && (
                  <div>
                    <dt>{korean ? "자료 이동 수단" : "Mode label"}</dt>
                    <dd>{row.modeLabel}</dd>
                  </div>
                )}
                {row.travelModeLabel && (
                  <div>
                    <dt>{korean ? "자료 경로 유형" : "Travel mode label"}</dt>
                    <dd>{row.travelModeLabel}</dd>
                  </div>
                )}
              </dl>
            )}
            {(row.directionsUrl || row.sourceUrl) && (
              <div className="route-source-links">
                <SourceLink href={row.directionsUrl}>
                  {korean ? "경로 링크 열기" : "Open directions link"}
                </SourceLink>
                <SourceLink href={row.sourceUrl}>
                  {korean ? "출처 링크 열기" : "Open source link"}
                </SourceLink>
              </div>
            )}
            {(row.plan || row.budget || row.notes) && (
              <details className="route-source-details">
                <summary>
                  {korean ? "계획 메모와 참고" : "Plan notes & details"}
                </summary>
                <dl>
                  {row.plan && (
                    <div>
                      <dt>{korean ? "계획" : "Plan"}</dt>
                      <dd>{row.plan}</dd>
                    </div>
                  )}
                  {row.budget && (
                    <div>
                      <dt>{korean ? "예산 표기" : "Budget label"}</dt>
                      <dd>{row.budget}</dd>
                    </div>
                  )}
                  {row.notes && (
                    <div>
                      <dt>{korean ? "메모" : "Notes"}</dt>
                      <dd>{row.notes}</dd>
                    </div>
                  )}
                </dl>
              </details>
            )}
          </li>
        ))}
      </ol>
      {!visibleRows.length && (
        <p className="route-source-empty">
          {korean
            ? "검색어와 일치하는 경로가 없습니다."
            : "No source routes match this search."}
        </p>
      )}

      <details className="route-source-original">
        <summary>{korean ? "원본 JSON 보기" : "View original JSON"}</summary>
        <pre>{rawText}</pre>
      </details>
    </div>
  )
}
