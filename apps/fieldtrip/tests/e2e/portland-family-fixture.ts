import type { Page } from "@playwright/test"
import type { Activity, AppStore, DayPlan, Evidence, Place, RouteLeg, Trip } from "../../src/domain/model"

const fixtureEvidence = (id: string): Evidence => ({
  id: `fixture-evidence:${id}`,
  field: "test_fixture",
  sourceUrl: null,
  sourceName: "Playwright fixture",
  observedAt: null,
  validUntil: null,
  status: "unverified",
  note: "Synthetic test data. Coordinates, place names, and geometry are not travel guidance.",
})

const fixtureCoordinateEvidence = (id: string): Evidence => ({
  id: `fixture-coordinate:${id}`,
  field: "coordinate",
  sourceUrl: null,
  sourceName: "Playwright fixture",
  observedAt: "2026-11-27T12:00:00.000Z",
  validUntil: null,
  status: "estimate",
  note: "Synthetic coordinate used to test map and directions behavior; not travel guidance.",
})

const places: Place[] = [
  { id: "pdx-a", name: "Example Garden", localName: null, coordinate: [-122.681, 45.520], coordinateKind: "representative_point", address: null, sourceUrl: null, evidence: [fixtureEvidence("pdx-a"), fixtureCoordinateEvidence("pdx-a")], familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null }, photoIds: [] },
  { id: "pdx-b", name: "Example Bookshop", localName: null, coordinate: [-122.685, 45.524], coordinateKind: "representative_point", address: null, sourceUrl: null, evidence: [fixtureEvidence("pdx-b"), fixtureCoordinateEvidence("pdx-b")], familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null }, photoIds: [] },
  { id: "pdx-c", name: "Example Children's Museum", localName: null, coordinate: [-122.667, 45.515], coordinateKind: "representative_point", address: null, sourceUrl: null, evidence: [fixtureEvidence("pdx-c"), fixtureCoordinateEvidence("pdx-c")], familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null }, photoIds: [] },
  { id: "pdx-d", name: "Example Picnic Park", localName: null, coordinate: [-122.696, 45.508], coordinateKind: "representative_point", address: null, sourceUrl: null, evidence: [fixtureEvidence("pdx-d"), fixtureCoordinateEvidence("pdx-d")], familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null }, photoIds: [] },
  { id: "pdx-e", name: "Example Market", localName: null, coordinate: [-122.673, 45.530], coordinateKind: "representative_point", address: null, sourceUrl: null, evidence: [fixtureEvidence("pdx-e"), fixtureCoordinateEvidence("pdx-e")], familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null }, photoIds: [] },
]

function activity(id: string, title: string, placeId: string, priority: Activity["priority"], targetStart: string): Activity {
  return {
    id, placeId, title, localTitle: null, kind: "place", priority, status: "planned",
    targetStart, targetEnd: null, targetTimeText: targetStart, timeStatus: "planned", durationMinutes: 45, delayMinutes: 0,
    fixed: false, fixedReason: null, openingWindow: { opens: null, closes: null, status: "unknown" }, dependencies: [],
    branchKind: "main", reason: "Synthetic cross-browser itinerary fixture.", notes: "Not real operating or travel information.",
  }
}

function schematicWalk(id: string, from: Activity, to: Activity, points: [number, number][]): RouteLeg {
  return {
    id, fromActivityId: from.id, toActivityId: to.id, mode: "walk", label: "Example walk · test only",
    segments: [{
      id: `${id}:segment`, kind: "walk", mode: "walk", departure: null, arrival: null,
      durationMinutes: 12, durationStatus: "estimate", distanceKm: null, geometry: points,
      geometryQuality: "schematic", boardAt: null, exitAt: null, operatorPolicy: null,
      sourceUrl: null, sourceName: "Synthetic test fixture", note: "Schematic test line; not a real route.",
    }],
    geometryQuality: "schematic", branchKind: "main", continuityGroup: null, reconnectRequired: false,
  }
}

function day(index: number, firstPlace: string, secondPlace: string, thirdPlace: string): DayPlan {
  const first = activity(`pdx-${index}-first`, `Example stop ${index}A`, firstPlace, "core", "09:00")
  const second = activity(`pdx-${index}-second`, `Example stop ${index}B`, secondPlace, "optional", "11:00")
  const third = activity(`pdx-${index}-third`, `Example stop ${index}C`, thirdPlace, "optional", "13:00")
  const coordinates = new Map(places.map((place) => [place.id, place.coordinate!]))
  const legs = [
    schematicWalk(`pdx-walk-${index}-a-b`, first, second, [coordinates.get(firstPlace)!, coordinates.get(secondPlace)!]),
    schematicWalk(`pdx-walk-${index}-b-c`, second, third, [coordinates.get(secondPlace)!, coordinates.get(thirdPlace)!]),
  ]
  return {
    id: `day:portland-${index}`, date: `2027-03-${String(10 + index).padStart(2, "0")}`, label: `Day ${index}`,
    startTime: "08:00", endTime: "18:00", protectedWindows: [], lastDeparture: null,
    activities: [first, second, third], legs,
  }
}

const baseline = {
  id: "baseline:portland-family-weekend",
  name: "Maximum plan",
  parentScenarioId: null,
  createdAt: "2026-11-27T12:00:00.000Z",
  immutable: true,
  days: [
    day(1, "pdx-a", "pdx-b", "pdx-c"),
    day(2, "pdx-c", "pdx-a", "pdx-d"),
    day(3, "pdx-e", "pdx-c", "pdx-a"),
    day(4, "pdx-d", "pdx-e", "pdx-b"),
    day(5, "pdx-b", "pdx-d", "pdx-e"),
  ],
  edits: [],
}

const trip: Trip = {
  id: "portland-family-weekend-2027",
  name: "Portland family weekend · test fixture",
  timezone: "America/Los_Angeles",
  locale: "en",
  archived: false,
  createdAt: "2026-11-27T12:00:00.000Z",
  baseScenarioId: baseline.id,
  activeScenarioId: baseline.id,
  scenarios: [baseline],
  places,
  bookings: [],
  costs: [],
  evidence: [],
  familyProfile: { adults: 2, infantAgeMonths: null, policies: [], warmRefuges: [], operatorQuestions: [] },
}

export const portlandFamilyTestStore: AppStore = { schemaVersion: 1, activeTripId: trip.id, trips: [trip] }

export async function seedPortlandFamilyTrip(page: Page): Promise<void> {
  await page.locator(".plan-title-row h1").waitFor({ state: "visible" })
  await page.evaluate(async (value) => {
    const db = await new Promise<IDBDatabase>((resolveDb, rejectDb) => {
      const request = indexedDB.open("fieldtrip-v1")
      request.onsuccess = () => resolveDb(request.result)
      request.onerror = () => rejectDb(request.error)
    })
    await new Promise<void>((resolveWrite, rejectWrite) => {
      const transaction = db.transaction("stores", "readwrite")
      transaction.objectStore("stores").put({ ...value, id: "root" })
      transaction.oncomplete = () => resolveWrite()
      transaction.onerror = () => rejectWrite(transaction.error)
      transaction.onabort = () => rejectWrite(transaction.error)
    })
    db.close()
  }, portlandFamilyTestStore)
  await page.reload({ waitUntil: "domcontentloaded" })
  await page.getByRole("heading", { name: "Portland family weekend · test fixture" }).waitFor({ state: "visible" })
}
