import type { DayPlan } from "@/domain/model"

export type MapCoordinate = [longitude: number, latitude: number]

function usableRouteCoordinates(segments: { geometry: MapCoordinate[] | null }[] | undefined): MapCoordinate[] | null {
  const geometry = segments?.find((segment) => segment.geometry && segment.geometry.length > 1)?.geometry
  if (!geometry) return null

  const coordinates = geometry.filter(([longitude, latitude]) =>
    Number.isFinite(longitude) && Number.isFinite(latitude)
    && longitude >= -180 && longitude <= 180
    && latitude >= -90 && latitude <= 90,
  )
  return coordinates.length > 1 ? coordinates : null
}

export function selectedRouteCoordinates(
  days: DayPlan[],
  selectedLegId: string | null,
  selectedActivityId: string | null,
): MapCoordinate[] | null {
  if (selectedLegId) {
    const leg = days.flatMap((day) => day.legs).find((item) => item.id === selectedLegId)
    if (leg) return usableRouteCoordinates(leg.segments)
  }

  if (!selectedActivityId) return null
  const activity = days.flatMap((day) => day.activities).find((item) => item.id === selectedActivityId)
  return usableRouteCoordinates(activity?.segments)
}
