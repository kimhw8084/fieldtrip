import type { DayPlan, Segment } from "@/domain/model"
import { mapSegmentCoordinates } from "./map-routes"

export type MapCoordinate = [longitude: number, latitude: number]

function usableRouteCoordinates(segments: Segment[] | undefined): MapCoordinate[] | null {
  const coordinates = segments?.flatMap((segment) => mapSegmentCoordinates(segment) ?? []) ?? []
  return coordinates.length > 1 ? coordinates : null
}

export function selectedRouteCoordinates(
  days: DayPlan[],
  selectedLegId: string | null,
  selectedActivityId: string | null,
  selectedSegmentId: string | null = null,
  visibleModes: ReadonlySet<string> | null = null,
): MapCoordinate[] | null {
  const focusSegments = (segments: Segment[] | undefined) => {
    const visible = visibleModes === null ? segments : segments?.filter((segment) => visibleModes.has(segment.mode))
    const selectedSegment = selectedSegmentId ? visible?.find((segment) => segment.id === selectedSegmentId) : undefined
    return usableRouteCoordinates(selectedSegment && mapSegmentCoordinates(selectedSegment) ? [selectedSegment] : visible)
  }
  if (selectedLegId) {
    const leg = days.flatMap((day) => day.legs).find((item) => item.id === selectedLegId)
    if (leg) return focusSegments(leg.segments)
  }

  if (!selectedActivityId) return null
  const activity = days.flatMap((day) => day.activities).find((item) => item.id === selectedActivityId)
  return focusSegments(activity?.segments)
}
