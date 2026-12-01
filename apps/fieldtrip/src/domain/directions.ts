import type { Activity, Place, Trip } from "./model"

function safeHttpsUrl(value: string | null | undefined): string | null {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === "https:" ? url.href : null
  } catch {
    return null
  }
}

function hasUsableCoordinate(place: Place | undefined, visitDate: string): boolean {
  if (!place?.coordinate || !place.coordinateKind) return false
  const evidence = place.evidence.find((item) => item.field === "coordinate")
  if (!evidence || (!evidence.sourceName?.trim() && !evidence.sourceUrl)) return false
  if (["stale", "conflict", "unknown"].includes(evidence.status)) return false
  if (evidence.validUntil && visitDate > evidence.validUntil.slice(0, 10)) return false
  return true
}

export function buildDirectionsUrl(activity: Activity, linkedPlace: Place | undefined, trip: Trip, visitDate: string): string {
  const suppliedUrl = safeHttpsUrl(activity.transport?.navigationUrl)
  if (suppliedUrl) return suppliedUrl

  const url = new URL("https://www.google.com/maps/dir/")
  url.searchParams.set("api", "1")

  const origin = activity.transport ? trip.places.find((place) => place.id === activity.transport?.fromPlaceId) : undefined
  const destination = activity.transport
    ? trip.places.find((place) => place.id === activity.transport?.toPlaceId) ?? linkedPlace
    : linkedPlace

  const coordinates = hasUsableCoordinate(destination, visitDate) && destination?.coordinate
  const destinationLabel = destination?.address?.trim()
    || destination?.localName?.trim()
    || destination?.name?.trim()
    || activity.localTitle?.trim()
    || activity.title

  url.searchParams.set("destination", coordinates ? `${coordinates[1]},${coordinates[0]}` : destinationLabel)

  if (hasUsableCoordinate(origin, visitDate) && origin?.coordinate) {
    url.searchParams.set("origin", `${origin.coordinate[1]},${origin.coordinate[0]}`)
  }

  const mode = activity.transport?.mode
  url.searchParams.set("travelmode", mode === "walk" ? "walking" : mode === "drive" || mode === "taxi" ? "driving" : "transit")
  return url.href
}
