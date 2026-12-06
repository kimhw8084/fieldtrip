import type { Place, Scenario, Segment } from "./model"
import { buildWalkRouteBatch } from "./route-batch"

export interface AffectedWalkRouteJob {
  dayId: string
  legIds: string[]
}

function connectionKey(item: {
  legId: string
  fromActivityId: string
  toActivityId: string
  fromPlaceId: string
  toPlaceId: string
  fromCoordinateRevision: string
  toCoordinateRevision: string
  fromCoordinate: [number, number]
  toCoordinate: [number, number]
}) {
  return [
    item.legId, item.fromActivityId, item.toActivityId, item.fromPlaceId, item.toPlaceId,
    item.fromCoordinateRevision, item.toCoordinateRevision,
    item.fromCoordinate.join(","), item.toCoordinate.join(","),
  ].join("\u001f")
}

export function newlyEligibleWalkRouteJobs(previous: Scenario | null, next: Scenario, previousPlaces: Place[], nextPlaces = previousPlaces): AffectedWalkRouteJob[] {
  const previousConnections = new Set<string>()
  for (const day of previous?.days ?? []) {
    for (const item of buildWalkRouteBatch(day, previousPlaces, Number.MAX_SAFE_INTEGER).eligible) {
      previousConnections.add(`${day.id}\u001e${connectionKey(item)}`)
    }
  }

  const jobs = new Map<string, Set<string>>()
  for (const day of next.days) {
    for (const item of buildWalkRouteBatch(day, nextPlaces, Number.MAX_SAFE_INTEGER).eligible) {
      if (previousConnections.has(`${day.id}\u001e${connectionKey(item)}`)) continue
      const legIds = jobs.get(day.id) ?? new Set<string>()
      legIds.add(item.legId)
      jobs.set(day.id, legIds)
    }
  }

  return [...jobs].map(([dayId, legIds]) => ({ dayId, legIds: [...legIds] }))
}

function addStaleEndpointNote(note: string) {
  const warning = "The saved route line was cleared after an endpoint changed. Refresh route and duration before relying on this connection."
  return note.includes(warning) ? note : [note, warning].filter(Boolean).join(" ")
}

function staleSegment(segment: Segment): Segment {
  if (!segment.geometry?.length) return segment
  return {
    ...segment,
    geometry: null,
    geometryQuality: "unknown",
    durationStatus: segment.durationMinutes === null ? segment.durationStatus : "stale",
    geometryDistanceKm: null,
    geometryDurationMinutes: null,
    geometryEndpointSnapMeters: null,
    note: addStaleEndpointNote(segment.note),
  }
}

export function invalidateRoutesForPlaceCoordinateChange(scenario: Scenario, placeId: string): Scenario {
  let changed = false
  const days = scenario.days.map((day) => {
    const activityById = new Map(day.activities.map((activity) => [activity.id, activity]))
    const legs = day.legs.map((leg) => {
      const fromPlaceId = leg.segments.find((segment) => segment.fromPlaceId != null)?.fromPlaceId ?? activityById.get(leg.fromActivityId)?.placeId
      const toPlaceId = leg.segments.find((segment) => segment.toPlaceId != null)?.toPlaceId ?? activityById.get(leg.toActivityId)?.placeId
      const touchesPlace = fromPlaceId === placeId
        || toPlaceId === placeId
        || leg.segments.some((segment) => segment.fromPlaceId === placeId || segment.toPlaceId === placeId)
      if (!touchesPlace || !leg.segments.some((segment) => segment.geometry?.length)) return leg

      const segments = leg.segments.map(staleSegment)
      changed = true
      return { ...leg, segments, geometryQuality: "unknown" as const, reconnectRequired: true }
    })
    return legs.some((leg, index) => leg !== day.legs[index]) ? { ...day, legs } : day
  })
  return changed ? { ...scenario, days } : scenario
}
