import type { Place, Scenario, Segment } from "./model"
import { buildWalkRouteBatch, routeLegPlaceEndpoints } from "./route-batch"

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
      const { fromPlaceId, toPlaceId } = routeLegPlaceEndpoints(
        leg,
        activityById.get(leg.fromActivityId)?.placeId,
        activityById.get(leg.toActivityId)?.placeId,
      )
      const matchingSegments = new Set(leg.segments
        .filter((segment) => segment.fromPlaceId === placeId || segment.toPlaceId === placeId)
        .map((segment) => segment.id))
      const hasExplicitOrigin = leg.segments.some((segment) => segment.fromPlaceId)
      const hasExplicitDestination = leg.segments.some((segment) => segment.toPlaceId)
      const segmentsToStale = matchingSegments.size ? matchingSegments : new Set<string>()
      if (!matchingSegments.size && !hasExplicitOrigin && !hasExplicitDestination && (fromPlaceId === placeId || toPlaceId === placeId)) {
        for (const segment of leg.segments) segmentsToStale.add(segment.id)
      } else {
        if (fromPlaceId === placeId && !hasExplicitOrigin) {
          const firstMapped = leg.segments.find((segment) => segment.geometry?.length)
          if (firstMapped) segmentsToStale.add(firstMapped.id)
        }
        if (toPlaceId === placeId && !hasExplicitDestination) {
          const lastMapped = [...leg.segments].reverse().find((segment) => segment.geometry?.length)
          if (lastMapped) segmentsToStale.add(lastMapped.id)
        }
      }
      if (!segmentsToStale.size) return leg
      if (![...segmentsToStale].some((segmentId) => leg.segments.find((segment) => segment.id === segmentId)?.geometry?.length)) return leg

      const segments = leg.segments.map((segment) => segmentsToStale.has(segment.id) ? staleSegment(segment) : segment)
      changed = true
      return { ...leg, segments, geometryQuality: "unknown" as const, reconnectRequired: true }
    })
    const activities = day.activities.map((activity) => {
      const segments = activity.segments?.map((segment) => {
        const touchesPlace = segment.fromPlaceId === placeId || segment.toPlaceId === placeId
          || activity.transport?.fromPlaceId === placeId || activity.transport?.toPlaceId === placeId
        if (!touchesPlace || !segment.geometry?.length) return segment
        changed = true
        return staleSegment(segment)
      })
      if (!segments || segments.every((segment, index) => segment === activity.segments?.[index])) return activity
      return { ...activity, segments, ...(activity.transport ? { transport: { ...activity.transport, geometryQuality: "unknown" as const } } : {}) }
    })
    return legs.some((leg, index) => leg !== day.legs[index]) || activities.some((activity, index) => activity !== day.activities[index]) ? { ...day, legs, activities } : day
  })
  return changed ? { ...scenario, days } : scenario
}
