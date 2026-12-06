import type { Activity, DayPlan, DaySchedule, RouteLeg, ScheduleIssue } from "./model"

function addMinutes(value: string, minutes: number): string {
  const [hours, rest] = value.split(":").map(Number)
  const total = Math.round(hours * 60 + rest + minutes)
  const dayMinutes = ((total % 1440) + 1440) % 1440
  return `${String(Math.floor(dayMinutes / 60)).padStart(2, "0")}:${String(dayMinutes % 60).padStart(2, "0")}`
}

function minutes(value: string | null): number | null {
  if (!value) return null
  const [hours, mins] = value.split(":").map(Number)
  return hours * 60 + mins
}

function openingHoursIssue(activity: Activity, visitDate: string, arrival: string | null, departure: string | null, timingKnown: boolean) {
  if (activity.transport || !activity.placeId) return null
  const window = activity.openingWindow
  if (window?.validUntil && visitDate > window.validUntil) {
    return {
      severity: "unknown" as const,
      code: "opening_hours_stale",
      message: `${activity.title}: the opening-hours source expires before this visit.`,
    }
  }
  if (!window || window.status !== "verified" || !window.opens || !window.closes) {
    return {
      severity: "unknown" as const,
      code: "opening_hours_unknown",
      message: `${activity.title}: opening hours are unknown or need a current source.`,
    }
  }
  const arrivalMinutes = minutes(arrival)
  if (arrivalMinutes === null || !timingKnown) {
    return {
      severity: "unknown" as const,
      code: "opening_check_unknown",
      message: `${activity.title}: visit timing is too uncertain to check against sourced opening hours.`,
    }
  }
  const opens = minutes(window.opens)!
  const closes = minutes(window.closes)!
  const overnight = closes <= opens
  let adjustedArrival = arrivalMinutes
  if (overnight && adjustedArrival < closes) adjustedArrival += 1440
  const closingMinute = overnight && adjustedArrival >= opens ? closes + 1440 : closes
  const departureMinutes = minutes(departure)
  const arrivalOutside = adjustedArrival < opens || adjustedArrival >= closingMinute
  const visitRunsPastClose = departureMinutes !== null && (overnight && departureMinutes < opens ? departureMinutes + 1440 : departureMinutes) > closingMinute
  if (arrivalOutside || visitRunsPastClose) {
    return {
      severity: "blocking" as const,
      code: "opening_hours_conflict",
      message: `${activity.title}: planned visit falls outside its sourced opening hours (${window.opens}–${window.closes}).`,
    }
  }
  if (departureMinutes === null) {
    return {
      severity: "unknown" as const,
      code: "opening_check_unknown",
      message: `${activity.title}: opening is plausible, but visit duration is unknown.`,
    }
  }
  return null
}

export function nextTravelCheck(day: DayPlan, activity: Activity): "geometry_unknown" | "geometry_reference" | "connection_unknown" | null {
  if (activity.transport?.geometryQuality === "unknown") return "geometry_unknown"
  if (activity.transport?.geometryQuality === "reference") return "geometry_reference"
  const routeIssues = calculateDay(day).issues.filter((issue) => issue.activityId === activity.id)
  if (routeIssues.some((issue) => ["transport_endpoint_mismatch", "route_unknown", "reconnect_required"].includes(issue.code))) {
    return "connection_unknown"
  }
  return null
}

export function boardingCutoffPlan(activity: Activity): { cutoffMinutes: number; departureTarget: string | null; boardBy: string | null; dayOffset: number | null } | null {
  const cutoffMinutes = activity.transport?.boardingCutoffMinutes
  if (cutoffMinutes === undefined || cutoffMinutes === null || cutoffMinutes <= 0) return null
  const departureTarget = activity.targetStart
  if (!departureTarget) return { cutoffMinutes, departureTarget: null, boardBy: null, dayOffset: null }
  const departureMinutes = minutes(departureTarget)
  if (departureMinutes === null) return { cutoffMinutes, departureTarget, boardBy: null, dayOffset: null }
  return {
    cutoffMinutes,
    departureTarget,
    boardBy: addMinutes(departureTarget, -cutoffMinutes),
    dayOffset: Math.floor((departureMinutes - cutoffMinutes) / 1440),
  }
}

export function calculateDay(day: DayPlan): DaySchedule {
  const issues: ScheduleIssue[] = []
  const rows = []
  let cursor = day.startTime
  let previous: Activity | null = null
  let unbufferedWindowTransitions = 0

  for (const activity of day.activities) {
    if (activity.status === "skipped") continue
    const leg = previous && day.legs.find((item) => item.fromActivityId === previous?.id && item.toActivityId === activity.id)
    const coveredByTransport = !leg && Boolean(activity.transport || previous?.transport)
    const previousPlace = previous?.transport?.toPlaceId ?? previous?.placeId
    const transportConnects = !previous || !coveredByTransport || (activity.transport
      ? previousPlace === activity.transport.fromPlaceId
      : previous?.transport?.toPlaceId === activity.placeId)
    const knownTravel = leg && !leg.reconnectRequired && leg.segments.every((segment) => segment.durationMinutes !== null)
      ? leg.segments.reduce((sum, segment) => sum + (segment.durationMinutes ?? 0), 0)
      : !leg && transportConnects && activity.transport
        ? activity.durationMinutes
        : !leg && transportConnects && previous?.transport
          ? 0
          : null
    const needsTravel = previous !== null
    if (needsTravel && coveredByTransport && !transportConnects) {
      issues.push({ id: `transport-gap:${previous?.id}:${activity.id}`, activityId: activity.id, severity: "blocking", code: "transport_endpoint_mismatch", message: `${previousPlace ?? "Unknown place"} does not connect to the source endpoint for ${activity.title}.` })
      cursor = null
    } else if (needsTravel && knownTravel === null) {
      issues.push({
        id: `route:${previous?.id}:${activity.id}`,
        activityId: activity.id,
        severity: "unknown",
        code: "route_unknown",
        message: `${previous?.title} → ${activity.title}: travel time or route is unknown.`,
      })
      const previousEnd = minutes(previous?.targetEnd ?? null)
      const nextStart = minutes(activity.targetStart)
      if (previousEnd !== null && nextStart !== null && nextStart <= previousEnd) unbufferedWindowTransitions += 1
      cursor = null
    } else if (cursor && knownTravel !== null) {
      cursor = addMinutes(cursor, knownTravel)
    }
    if (cursor && activity.delayMinutes > 0) cursor = addMinutes(cursor, activity.delayMinutes)

    if (leg?.reconnectRequired) {
      issues.push({ id: `reconnect:${leg.id}`, activityId: activity.id, severity: "blocking", code: "reconnect_required", message: `A new route from ${previous?.title} to ${activity.title} needs evidence.` })
    }

    const target = minutes(activity.targetStart)
    const actualArrival = cursor
    let arrival = cursor
    if (activity.fixed && target !== null) {
      if (actualArrival !== null && minutes(actualArrival)! > target) {
        issues.push({ id: `late:${activity.id}`, activityId: activity.id, severity: "blocking", code: "fixed_anchor_late", message: `${activity.title} would reach its fixed time late.` })
      }
      arrival = activity.targetStart
    } else if (activity.targetStart) {
      arrival = activity.targetStart
    }

    const dwell = activity.transport ? null : activity.durationMinutes
    const departure = activity.transport
      ? activity.targetEnd ?? (arrival && activity.durationMinutes !== null ? addMinutes(arrival, activity.durationMinutes) : null)
      : arrival && dwell !== null ? addMinutes(arrival, dwell) : activity.targetEnd
    if (activity.targetStart && activity.timeStatus !== "verified") {
      issues.push({ id: `time:${activity.id}`, activityId: activity.id, severity: "unknown", code: "time_not_verified", message: `${activity.title}: planned time needs verification.` })
    }
    if (!activity.transport && activity.durationMinutes === null) {
      issues.push({ id: `dwell:${activity.id}`, activityId: activity.id, severity: "unknown", code: "dwell_unknown", message: `${activity.title}: visit or activity duration is unknown.` })
    }

    if (day.endTime && departure && minutes(departure)! > minutes(day.endTime)!) {
      issues.push({ id: `end:${activity.id}`, activityId: activity.id, severity: "warning", code: "day_end_target", message: `${activity.title} extends past the day end target.` })
    }
    rows.push({ activity, arrival, departure, dwellMinutes: dwell, travelMinutes: activity.transport ? activity.durationMinutes : knownTravel, timingKnown: arrival !== null && (activity.transport ? activity.durationMinutes !== null : dwell !== null) && (!needsTravel || knownTravel !== null) })
    const openingIssue = openingHoursIssue(activity, day.date, arrival, departure, rows.at(-1)!.timingKnown)
    if (openingIssue) issues.push({ id: `opening:${activity.id}`, activityId: activity.id, ...openingIssue })
    cursor = departure
    previous = activity
  }

  if (unbufferedWindowTransitions > 0) {
    issues.push({
      id: `window-buffer:${day.id}`,
      activityId: null,
      severity: "unknown",
      code: "planned_window_buffer_unknown",
      message: String(unbufferedWindowTransitions),
    })
  }

  for (const window of day.protectedWindows) {
    if (!window.start || !window.end) {
      issues.push({ id: `protected:${window.kind}`, activityId: null, severity: "unknown", code: "protected_window_unknown", message: `${window.label}: time window is not set.` })
      continue
    }
    const overlapping = rows.find(({ arrival, departure }) => {
      const start = minutes(arrival)
      const end = minutes(departure)
      return start !== null && end !== null && start < minutes(window.end)! && end > minutes(window.start)!
    })
    if (overlapping) {
      issues.push({ id: `protect-conflict:${window.kind}`, activityId: overlapping.activity.id, severity: "blocking", code: "protected_window_conflict", message: `${overlapping.activity.title} overlaps protected ${window.kind} time.` })
    }
  }

  if (!day.lastDeparture?.at) {
    issues.push({ id: `last:${day.id}`, activityId: null, severity: "unknown", code: "last_departure_unknown", message: day.lastDeparture?.label ? `${day.lastDeparture.label}: departure time is unknown.` : "Latest safe departure is not recorded for this day." })
  } else if (day.lastDeparture.source !== "verified") {
    issues.push({ id: `last:${day.id}`, activityId: null, severity: "unknown", code: "last_departure_unverified", message: `${day.lastDeparture.label}: last departure is not verified.` })
  }

  return { rows, issues }
}

export function connectionTiming(day: DayPlan, leg: RouteLeg) {
  const schedule = calculateDay(day)
  const from = schedule.rows.find((row) => row.activity.id === leg.fromActivityId)
  const to = schedule.rows.find((row) => row.activity.id === leg.toActivityId)
  const firstSegment = leg.segments[0]
  const lastSegment = leg.segments.at(-1)
  const durationKnown = leg.segments.length > 0 && !leg.reconnectRequired && leg.segments.every((segment) => segment.durationMinutes !== null)
  const durationMinutes = durationKnown ? leg.segments.reduce((sum, segment) => sum + (segment.durationMinutes ?? 0), 0) : null
  const scheduleWindowKnown = durationKnown && to?.travelMinutes !== null && to?.travelMinutes !== undefined
  return {
    departure: firstSegment?.departure ?? (scheduleWindowKnown ? from?.departure ?? null : null),
    arrival: lastSegment?.arrival ?? (scheduleWindowKnown ? to?.arrival ?? null : null),
    durationMinutes,
    timingSource: firstSegment?.departure || lastSegment?.arrival ? "segment" as const : scheduleWindowKnown ? "planned" as const : "unknown" as const,
  }
}

export function dropFirstActivities(day: DayPlan): Activity[] {
  const planned = day.activities.filter((activity) => activity.status === "planned")
  const position = new Map(day.activities.map((activity, index) => [activity.id, index]))
  const dependentCount = new Map<string, number>()
  for (const activity of planned) {
    for (const dependencyId of new Set(activity.dependencies)) {
      dependentCount.set(dependencyId, (dependentCount.get(dependencyId) ?? 0) + 1)
    }
  }
  const priorityRank: Record<Activity["priority"], number> = { optional: 0, strong: 1, core: 2, recovery: 3 }
  const branchRank: Record<Activity["branchKind"], number> = { bonus: 0, conditional: 1, swap: 2, choice: 3, main: 4, recovery: 5 }
  const startTime = (activity: Activity) => activity.targetStart ? minutes(activity.targetStart) : null

  return planned
    .filter((activity) => !activity.fixed && activity.priorityEvidenceStatus !== "unknown" && (activity.priority === "optional" || activity.priority === "strong"))
    .sort((a, b) => {
      const priorityDifference = priorityRank[a.priority] - priorityRank[b.priority]
      if (priorityDifference) return priorityDifference
      const branchDifference = branchRank[a.branchKind] - branchRank[b.branchKind]
      if (branchDifference) return branchDifference
      const dependencyDifference = (dependentCount.get(a.id) ?? 0) - (dependentCount.get(b.id) ?? 0)
      if (dependencyDifference) return dependencyDifference
      const aStart = startTime(a)
      const bStart = startTime(b)
      if (aStart !== null && bStart !== null && aStart !== bStart) return bStart - aStart
      if ((aStart === null) !== (bStart === null)) return aStart === null ? 1 : -1
      const positionDifference = (position.get(b.id) ?? 0) - (position.get(a.id) ?? 0)
      return positionDifference || a.id.localeCompare(b.id)
    })
}
