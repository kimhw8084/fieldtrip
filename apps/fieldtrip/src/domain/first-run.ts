import type { AppStore, Trip } from "./model"

function localDate(now: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now)
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]))
  return `${values.year}-${values.month}-${values.day}`
}

export function createFirstRunStore(now = new Date(), timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"): AppStore {
  const createdAt = now.toISOString()
  const scenarioId = "baseline:first-run-trip"
  const trip: Trip = {
    id: "first-run-trip",
    name: "New trip",
    timezone,
    locale: "en",
    archived: false,
    createdAt,
    baseScenarioId: scenarioId,
    activeScenarioId: scenarioId,
    scenarios: [{
      id: scenarioId,
      name: "Maximum plan",
      parentScenarioId: null,
      createdAt,
      immutable: true,
      days: [{
        id: "day:first-run-trip",
        date: localDate(now, timezone),
        label: "Day 1",
        startTime: null,
        endTime: null,
        protectedWindows: [],
        lastDeparture: null,
        activities: [],
        legs: [],
      }],
      edits: [],
    }],
    places: [],
    bookings: [],
    costs: [],
    evidence: [],
  }
  return { schemaVersion: 1, activeTripId: trip.id, trips: [trip] }
}
