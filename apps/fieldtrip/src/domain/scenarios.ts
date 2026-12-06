import type { Activity, ConditionalPlan, DayPlan, RouteLeg, Scenario, ScenarioEdit, Trip } from "./model"

const copy = <T,>(value: T): T => structuredClone(value)

export function createScenario(trip: Trip, name: string): Scenario {
  const active = trip.scenarios.find((item) => item.id === trip.activeScenarioId)
  if (!active) throw new Error("The selected scenario is unavailable.")
  return {
    id: crypto.randomUUID(),
    name: name.trim() || "What if…",
    parentScenarioId: active.id,
    createdAt: new Date().toISOString(),
    immutable: false,
    days: copy(active.days),
    edits: [],
  }
}

export function createConditionalScenario(trip: Trip, plan: ConditionalPlan, skippedActivityIds: string[]): Scenario {
  if (!trip.conditionalPlans?.some((item) => item.id === plan.id)) {
    throw new Error("This alternative is not part of the selected trip.")
  }
  let scenario = createScenario(trip, `If: ${plan.trigger}`.slice(0, 240))
  scenario.conditionalPlanId = plan.id

  for (const activityId of new Set(skippedActivityIds)) {
    const activity = scenario.days.flatMap((day) => day.activities).find((item) => item.id === activityId)
    if (!activity || activity.status !== "planned") throw new Error("Choose an active planned stop from this trip.")
    if (activity.fixed || activity.priority === "core" || activity.priorityEvidenceStatus === "unknown") throw new Error("Fixed, core, and unknown-priority activities need a separate confirmation before skipping.")
    scenario = setActivityStatus(scenario, activityId, "skipped", `Conditional alternative: ${plan.trigger}`)
  }
  return scenario
}

function recordEdit(scenario: Scenario, action: ScenarioEdit["action"], activityId: string, before: unknown, after: unknown, reason: string) {
  scenario.edits.push({ id: crypto.randomUUID(), action, activityId, before, after, at: new Date().toISOString(), reason })
}

export function setActivityStatus(scenarioInput: Scenario, activityId: string, status: Activity["status"], reason: string, options: { allowProtectedSkip?: boolean } = {}): Scenario {
  if (scenarioInput.immutable) throw new Error("The baseline plan cannot be edited. Create a scenario first.")
  const scenario = copy(scenarioInput)
  const day = scenario.days.find((item) => item.activities.some((activity) => activity.id === activityId))
  if (!day) throw new Error("Activity was not found.")
  const index = day.activities.findIndex((item) => item.id === activityId)
  const target = day.activities[index]
  if (status === "skipped" && (target.fixed || target.priority === "core" || target.priorityEvidenceStatus === "unknown") && !options.allowProtectedSkip) {
    throw new Error("Fixed, core, and unknown-priority activities need a separate confirmation before skipping.")
  }
  const before = day.activities[index].status
  if (before === status) return scenario
  day.activities[index].status = status
  recordEdit(scenario, status === "skipped" ? "skip" : status === "done" ? "complete" : "restore", activityId, before, status, reason)

  if (status === "skipped") {
    const previous = [...day.activities.slice(0, index)].reverse().find((item) => item.status !== "skipped")
    const next = day.activities.slice(index + 1).find((item) => item.status !== "skipped")
    day.legs = day.legs.filter((leg) => leg.fromActivityId !== activityId && leg.toActivityId !== activityId)
    if (previous && next) {
      const reconnection: RouteLeg = {
        id: `reconnect:${previous.id}:${next.id}`,
        fromActivityId: previous.id,
        toActivityId: next.id,
        mode: "unknown",
        label: `${previous.title} → ${next.title}`,
        segments: [{
          id: `unknown:${previous.id}:${next.id}`,
          kind: "transfer",
          mode: "unknown",
          departure: null,
          arrival: null,
          durationMinutes: null,
          durationStatus: "unknown",
          distanceKm: null,
          geometry: null,
          geometryQuality: "unknown",
          boardAt: null,
          exitAt: null,
          operatorPolicy: null,
          sourceUrl: null,
          sourceName: null,
          note: "New connection required after this scenario change.",
        }],
        geometryQuality: "unknown",
        branchKind: "main",
        continuityGroup: null,
        reconnectRequired: true,
      }
      day.legs.push(reconnection)
    }
  } else if (status === "planned") {
    const previous = [...day.activities.slice(0, index)].reverse().find((item) => item.status !== "skipped")
    const next = day.activities.slice(index + 1).find((item) => item.status !== "skipped")
    day.legs = day.legs.filter((leg) => !((leg.fromActivityId === previous?.id && leg.toActivityId === next?.id) || leg.fromActivityId === activityId || leg.toActivityId === activityId))
    const pairs = [[previous, day.activities[index]], [day.activities[index], next]] as const
    for (const [from, to] of pairs) {
      if (!from || !to) continue
      day.legs.push({
        id: `reconnect:${from.id}:${to.id}`,
        fromActivityId: from.id,
        toActivityId: to.id,
        mode: "unknown",
        label: `${from.title} → ${to.title}`,
        segments: [{ id: `unknown:${from.id}:${to.id}`, kind: "transfer", mode: "unknown", departure: null, arrival: null, durationMinutes: null, durationStatus: "unknown", distanceKm: null, geometry: null, geometryQuality: "unknown", boardAt: null, exitAt: null, operatorPolicy: null, sourceUrl: null, sourceName: null, note: "Route evidence required." }],
        geometryQuality: "unknown",
        branchKind: "main",
        continuityGroup: null,
        reconnectRequired: true,
      })
    }
  }
  return scenario
}

export function setActivityFixed(scenarioInput: Scenario, activityId: string, fixed: boolean, reason: string): Scenario {
  if (scenarioInput.immutable) throw new Error("The baseline plan cannot be edited. Create a scenario first.")
  const note = reason.trim()
  if (fixed && !note) throw new Error("Add a reason before marking this event fixed.")
  const scenario = copy(scenarioInput)
  const activity = scenario.days.flatMap((day) => day.activities).find((item) => item.id === activityId)
  if (!activity) throw new Error("Activity was not found.")
  const before = { fixed: activity.fixed, fixedReason: activity.fixedReason }
  const fixedReason = fixed ? note : null
  if (activity.fixed === fixed && activity.fixedReason === fixedReason) return scenario
  activity.fixed = fixed
  activity.fixedReason = fixedReason
  recordEdit(scenario, "fix", activityId, before, { fixed, fixedReason }, note || "Removed fixed status.")
  return scenario
}

export function moveActivity(scenarioInput: Scenario, activityId: string, direction: -1 | 1): Scenario {
  if (scenarioInput.immutable) throw new Error("The baseline plan cannot be edited. Create a scenario first.")
  const scenario = copy(scenarioInput)
  const day = scenario.days.find((item) => item.activities.some((activity) => activity.id === activityId))
  if (!day) throw new Error("Activity was not found.")
  const from = day.activities.findIndex((item) => item.id === activityId)
  const to = from + direction
  if (to < 0 || to >= day.activities.length || day.activities[to].fixed || day.activities[from].fixed) return scenario
  const before = day.activities.map((item) => item.id)
  ;[day.activities[from], day.activities[to]] = [day.activities[to], day.activities[from]]
  const after = day.activities.map((item) => item.id)
  recordEdit(scenario, "reorder", activityId, before, after, "Manual reorder")

  const active = day.activities.filter((item) => item.status !== "skipped")
  const oldByPair = new Map(day.legs.map((leg) => [`${leg.fromActivityId}|${leg.toActivityId}`, leg]))
  day.legs = active.slice(0, -1).map((item, index) => {
    const next = active[index + 1]
    const old = oldByPair.get(`${item.id}|${next.id}`)
    if (old) return old
    return {
      id: `reconnect:${item.id}:${next.id}`,
      fromActivityId: item.id,
      toActivityId: next.id,
      mode: "unknown" as const,
      label: `${item.title} → ${next.title}`,
      segments: [{ id: `unknown:${item.id}:${next.id}`, kind: "transfer" as const, mode: "unknown" as const, departure: null, arrival: null, durationMinutes: null, durationStatus: "unknown" as const, distanceKm: null, geometry: null, geometryQuality: "unknown" as const, boardAt: null, exitAt: null, operatorPolicy: null, sourceUrl: null, sourceName: null, note: "Reordered itinerary requires a new route." }],
      geometryQuality: "unknown" as const,
      branchKind: "main" as const,
      continuityGroup: null,
      reconnectRequired: true,
    }
  })
  return scenario
}

export function diffFromBaseline(trip: Trip, scenario: Scenario) {
  const base = trip.scenarios.find((item) => item.id === trip.baseScenarioId)
  const baselineActivities = base?.days.flatMap((day) => day.activities) ?? []
  const currentActivities = scenario.days.flatMap((day) => day.activities)
  const currentById = new Map(currentActivities.map((activity) => [activity.id, activity]))
  const baseById = new Map(baselineActivities.map((activity) => [activity.id, activity]))
  const collectRoutes = (days: DayPlan[]) => days.flatMap((day) => day.legs.map((leg) => ({ dayId: day.id, dayDate: day.date, dayLabel: day.label, leg })))
  const baselineRoutes = collectRoutes(base?.days ?? [])
  const currentRoutes = collectRoutes(scenario.days)
  const routeKey = (route: (typeof baselineRoutes)[number]) => `${route.dayId}\u001f${route.dayDate}\u001f${route.leg.id}`
  const currentRoutesByKey = new Map(currentRoutes.map((route) => [routeKey(route), route]))
  const baselineRoutesByKey = new Map(baselineRoutes.map((route) => [routeKey(route), route]))
  return {
    added: currentActivities.filter((activity) => !baseById.has(activity.id)),
    removed: baselineActivities.filter((activity) => !currentById.has(activity.id)),
    changed: baselineActivities.flatMap((baseline) => {
      const current = currentById.get(baseline.id)
      return current && JSON.stringify(current) !== JSON.stringify(baseline) ? [{ baseline, current }] : []
    }),
    routes: {
      added: currentRoutes.filter((route) => !baselineRoutesByKey.has(routeKey(route))),
      removed: baselineRoutes.filter((route) => !currentRoutesByKey.has(routeKey(route))),
      changed: baselineRoutes.flatMap((baseline) => {
        const current = currentRoutesByKey.get(routeKey(baseline))
        return current && JSON.stringify(current.leg) !== JSON.stringify(baseline.leg) ? [{ baseline, current }] : []
      }),
    },
  }
}

export function scenarioWithDays(scenarioInput: Scenario, days: DayPlan[]): Scenario {
  if (scenarioInput.immutable) throw new Error("The baseline plan cannot be edited.")
  return { ...copy(scenarioInput), days: copy(days) }
}
