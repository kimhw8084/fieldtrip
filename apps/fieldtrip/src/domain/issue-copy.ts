import type { DayPlan, ScheduleIssue } from "./model"
import type { Locale } from "./labels"

const copy: Record<string, Record<Locale, string>> = {
  transport_endpoint_mismatch: { en: "Transport endpoints do not connect to the preceding place.", ko: "교통 구간의 출발점과 이전 장소가 연결되지 않습니다." },
  route_unknown: { en: "Travel time or route is unknown.", ko: "이동 시간 또는 경로를 알 수 없습니다." },
  reconnect_required: { en: "A replacement route needs evidence.", ko: "새로 연결할 경로에 근거가 필요합니다." },
  fixed_anchor_late: { en: "This activity would arrive after its fixed time.", ko: "이 활동은 고정 시간보다 늦게 도착할 수 있습니다." },
  time_not_verified: { en: "Planned time needs verification.", ko: "예정 시간을 확인해야 합니다." },
  dwell_unknown: { en: "Visit or activity duration is unknown.", ko: "방문 또는 활동 시간이 미확인입니다." },
  day_end_target: { en: "This activity extends beyond the day-end target.", ko: "이 활동은 하루 종료 목표 시각을 넘깁니다." },
  opening_hours_stale: { en: "The opening-hours source expires before this visit.", ko: "방문일 전에 운영 시간 출처의 유효 기간이 끝납니다." },
  opening_hours_unknown: { en: "Opening hours need a current source.", ko: "현재 기준의 운영 시간 출처가 필요합니다." },
  opening_check_unknown: { en: "Timing is too uncertain to check against opening hours.", ko: "예정 시간이 불확실해 운영 시간과 비교할 수 없습니다." },
  opening_hours_conflict: { en: "Planned visit falls outside its sourced opening hours.", ko: "예정 방문 시간이 출처에 기록된 운영 시간과 맞지 않습니다." },
  protected_window_unknown: { en: "Protected-time window is not set.", ko: "보호 시간대를 설정하지 않았습니다." },
  protected_window_conflict: { en: "This activity overlaps protected time.", ko: "이 활동이 보호 시간대와 겹칩니다." },
  last_departure_unknown: { en: "Latest safe departure is not recorded for this day.", ko: "오늘의 마지막 안전 출발 시각이 기록되지 않았습니다." },
  last_departure_unverified: { en: "Latest safe departure is not verified.", ko: "마지막 안전 출발 시각을 확인하지 않았습니다." },
}

export function scheduleIssueMessage(issue: ScheduleIssue, day: DayPlan, locale: Locale): string {
  const activity = issue.activityId ? day.activities.find((item) => item.id === issue.activityId) : null
  const name = activity && locale === "ko" ? activity.localTitle || activity.title : activity?.title
  const prefix = name ? `${name}: ` : ""
  let message = copy[issue.code]?.[locale] ?? issue.message

  if (issue.code === "planned_window_buffer_unknown") {
    const count = Number(issue.message)
    return locale === "ko"
      ? `예정 시간대 ${count}개 전환이 맞닿거나 겹칩니다. 이동·회복 여유가 기록되지 않아 이동 및 체류 가능성은 미확인입니다.`
      : `${count} planned window transitions touch or overlap. No transfer or recovery buffer is recorded, so travel and dwell feasibility remain unknown.`
  }

  if (issue.code === "transport_endpoint_mismatch") {
    const from = issue.message.match(/^(.+) does not connect to the source endpoint/)?.[1]
    if (from) return locale === "ko" ? `${from} → ${name ?? "알 수 없는 장소"}: 교통 구간의 출발점이 연결되지 않습니다.` : `${from} → ${name ?? "unknown place"}: Transport endpoints do not connect.`
  }
  if (issue.code === "route_unknown") {
    const [from, to] = issue.message.match(/^(.+?) → (.+?): travel time or route is unknown\.$/)?.slice(1) ?? []
    if (from && to) {
      const fromActivity = day.activities.find((item) => item.title === from)
      const localizedFrom = fromActivity && locale === "ko" ? fromActivity.localTitle || fromActivity.title : from
      message = `${localizedFrom} → ${name ?? to}: ${copy.route_unknown[locale]}`
      return message
    }
  }
  if (issue.code === "reconnect_required") {
    const [, from, to] = issue.message.match(/^A new route from (.+) to (.+) needs evidence\.$/) ?? []
    if (from && to) {
      const fromActivity = day.activities.find((item) => item.title === from)
      const localizedFrom = fromActivity && locale === "ko" ? fromActivity.localTitle || fromActivity.title : from
      message = locale === "ko" ? `${localizedFrom} → ${name ?? to}: 새로 연결할 경로에 근거가 필요합니다.` : `${localizedFrom} → ${name ?? to}: A replacement route needs evidence.`
      return message
    }
  }
  if (issue.code === "opening_hours_conflict" && activity?.openingWindow?.opens && activity.openingWindow.closes) {
    message += ` (${activity.openingWindow.opens}–${activity.openingWindow.closes})`
  }
  if (issue.code === "opening_hours_stale" && activity?.openingWindow?.validUntil) {
    message += locale === "ko"
      ? ` (유효 기간 ${activity.openingWindow.validUntil} · 방문일 ${day.date})`
      : ` (valid through ${activity.openingWindow.validUntil}; visit ${day.date})`
  }
  if (issue.code.startsWith("protected_window_")) {
    const kind = issue.id.split(":")[1]
    const window = day.protectedWindows.find((item) => item.kind === kind)
    if (window?.label) message = `${window.label}: ${message}`
  }
  if (issue.code.startsWith("last_departure_") && day.lastDeparture) {
    const label = day.lastDeparture.label
    const time = day.lastDeparture.at
    const detail = [label, time].filter(Boolean).join(" · ")
    if (detail) message = `${detail}: ${message}`
  }
  return `${prefix}${message}`
}

export function scheduleIssueSeverityLabel(severity: ScheduleIssue["severity"], locale: Locale): string {
  if (locale === "ko") return severity === "blocking" ? "차단" : severity === "unknown" ? "미확인" : "참고"
  return severity === "blocking" ? "Blocker" : severity === "unknown" ? "Unknown" : "Note"
}
