import { describe, expect, it } from "vitest"
import type { Activity, Place, Scenario, Trip } from "../src/domain/model"
import { buildDirectionsUrl } from "../src/domain/directions"

const activity = (values: Partial<Activity> = {}): Activity => ({
  id: "arrival-task",
  placeId: "airport",
  title: "Collect stroller after baggage claim",
  localTitle: "수하물 뒤 유모차 수령",
  kind: "logistics",
  priority: "strong",
  status: "planned",
  targetStart: "10:00",
  targetEnd: null,
  targetTimeText: "10:00",
  timeStatus: "planned",
  durationMinutes: null,
  delayMinutes: 0,
  fixed: false,
  fixedReason: null,
  openingWindow: null,
  dependencies: [],
  branchKind: "main",
  reason: "Synthetic logistics activity.",
  notes: "Synthetic test data.",
  ...values,
})

const place = (values: Partial<Place> = {}): Place => ({
  id: "airport",
  name: "Central Terminal",
  localName: null,
  coordinate: null,
  coordinateKind: null,
  address: null,
  sourceUrl: null,
  evidence: [],
  familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null },
  photoIds: [],
  ...values,
})

function trip(places: Place[], current = activity()): Trip {
  const day = { id: "day-1", date: "2031-06-09", label: "Day 1", startTime: null, endTime: null, protectedWindows: [], lastDeparture: null, activities: [current], legs: [] }
  const baseline: Scenario = { id: "baseline", name: "Maximum plan", parentScenarioId: null, createdAt: "2026-12-01T00:00:00.000Z", immutable: true, days: [day], edits: [] }
  return {
    id: "synthetic-trip", name: "Synthetic family trip", timezone: "America/Los_Angeles", locale: "en", archived: false,
    createdAt: "2026-12-01T00:00:00.000Z", baseScenarioId: baseline.id, activeScenarioId: baseline.id,
    scenarios: [baseline], places, bookings: [], costs: [], evidence: [],
  }
}

describe("external directions", () => {
  it("uses the linked place name instead of a logistics task when no sourced point exists", () => {
    const destination = place()
    const url = new URL(buildDirectionsUrl(activity(), destination, trip([destination]), "2031-06-09"))

    expect(url.searchParams.get("destination")).toBe("Central Terminal")
    expect(url.searchParams.get("destination")).not.toContain("유모차")
  })

  it("uses typed point coordinates only while their evidence is current", () => {
    const origin = place({ id: "origin", name: "Origin", localName: null, coordinate: [-122.3321, 47.6062], coordinateKind: "representative_point", evidence: [{ id: "origin-coordinate", field: "coordinate", sourceUrl: null, sourceName: "Synthetic source", observedAt: null, validUntil: "2031-06-10T00:00:00.000Z", status: "estimate", note: "Synthetic point." }] })
    const destination = place({ coordinate: [-122.32, 47.61], coordinateKind: "venue_entrance", evidence: [{ id: "destination-coordinate", field: "coordinate", sourceUrl: null, sourceName: "Synthetic source", observedAt: null, validUntil: "2031-06-08T00:00:00.000Z", status: "verified", note: "Synthetic point." }] })
    const transport = activity({ transport: { mode: "rail", fromPlaceId: origin.id, toPlaceId: destination.id, geometryQuality: "unknown", boardAt: null, exitAt: null, operatorPolicy: null, sourceUrl: null, sourceName: null, navigationUrl: null } })
    const url = new URL(buildDirectionsUrl(transport, undefined, trip([origin, destination], transport), "2031-06-09"))

    expect(url.searchParams.get("origin")).toBe("47.6062,-122.3321")
    expect(url.searchParams.get("destination")).toBe("Central Terminal")
  })

  it("uses a place name when a typed point has no coordinate-field evidence", () => {
    const destination = place({
      name: "Airport terminal",
      localName: "Central Terminal",
      coordinate: [-122.32, 47.61],
      coordinateKind: "representative_point",
    })
    const url = new URL(buildDirectionsUrl(activity(), destination, trip([destination]), "2031-06-09"))

    expect(url.searchParams.get("destination")).toBe("Central Terminal")
  })

  it("preserves explicit HTTPS directions and ignores non-HTTPS custom URLs", () => {
    const destination = place()
    const tripValue = trip([destination])
    const safe = activity({ transport: { mode: "walk", fromPlaceId: "origin", toPlaceId: destination.id, geometryQuality: "unknown", boardAt: null, exitAt: null, operatorPolicy: null, sourceUrl: null, sourceName: null, navigationUrl: "https://maps.example/dir?to=airport" } })
    const unsafe = { ...safe, transport: { ...safe.transport!, navigationUrl: "javascript:alert(1)" } }

    expect(buildDirectionsUrl(safe, destination, tripValue, "2031-06-09")).toBe("https://maps.example/dir?to=airport")
    expect(new URL(buildDirectionsUrl(unsafe, destination, tripValue, "2031-06-09")).searchParams.get("destination")).toBe("Central Terminal")
  })
})
