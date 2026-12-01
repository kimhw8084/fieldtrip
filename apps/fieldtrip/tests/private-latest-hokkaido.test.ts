import { readFile } from "node:fs/promises"
import { readFileSync } from "node:fs"
import { strFromU8, unzipSync } from "fflate"
import { describe, expect, it } from "vitest"
import { attachHokkaidoReferencePackage, importHokkaidoTripZip } from "../src/domain/fieldtrip-interchange"
import { appStoreSchema } from "../src/domain/schema"
import { decryptPrivateBackup, encryptPrivateBackup } from "../src/domain/private-backup"
import { executionRouteGeometryNote, parseHokkaidoExecutionReference } from "../src/domain/hokkaido-execution-reference"
import { findMlitRailDayRouteCandidates, type MlitRailNetwork } from "../src/domain/mlit-rail"
import { createScenario } from "../src/domain/scenarios"
import { applyLocalRouteReferencePackage, parseLocalRouteReferencePackage } from "../src/domain/local-route-references"
import { routeGeometryCoverage } from "../src/domain/map-routes"

const currentPackagePath = process.env.FIELDTRIP_PRIVATE_HOKKAIDO_CURRENT_PACKAGE
const executionReferencePath = process.env.FIELDTRIP_PRIVATE_HOKKAIDO_V16_71_REFERENCE
const localRouteReferencePath = process.env.FIELDTRIP_LOCAL_ROUTE_REFERENCE_PACKAGE
const preservedFiles = [
  "trip.json", "itinerary.json", "places.json", "routes.json", "transport.json", "evidence.json",
  "activity_runbook.json", "family.json", "alternatives.json", "reservations.json", "costs.json",
  "meal_cards.json", "place_guides.json", "v1622/meal_dossier.json",
]

function sourceFile(trip: ReturnType<typeof importHokkaidoTripZip>, name: string) {
  return trip.legacySource?.files.find((file) => file.file === name)
}

describe.skipIf(!currentPackagePath)("latest private Hokkaido trip qualification", () => {
  it("imports the complete plan without dropping source records or upgrading unknowns", async () => {
    const archiveBytes = new Uint8Array(await readFile(currentPackagePath!))
    let trip: ReturnType<typeof importHokkaidoTripZip>
    try {
      trip = importHokkaidoTripZip(archiveBytes)
      appStoreSchema.parse({ schemaVersion: 1, activeTripId: trip.id, trips: [trip] })
    } catch {
      throw new Error("The latest private Hokkaido package failed import or local schema validation; package details are redacted.")
    }

    const archive = unzipSync(archiveBytes, { filter: (entry) => preservedFiles.includes(entry.name) })
    const importedSources = trip.legacySource?.files ?? []
    for (const name of preservedFiles) {
      const bytes = archive[name]
      const stored = sourceFile(trip, name)
      if (!bytes) continue
      expect(stored, `private source file ${name} is retained`).toBeDefined()
      const sourceText = strFromU8(bytes)
      expect(stored?.payload).toEqual(name.toLowerCase().endsWith(".json") ? JSON.parse(sourceText) as unknown : sourceText)
    }

    const itinerary = sourceFile(trip, "itinerary.json")?.payload as Record<string, { date?: string; activities?: { id?: string; priority?: string }[] }> | undefined
    const sourceDays = Object.values(itinerary ?? {}).sort((left, right) => String(left.date).localeCompare(String(right.date)))
    const sourceActivities = sourceDays.flatMap((day) => day.activities ?? [])
    const baseline = trip.scenarios.find((scenario) => scenario.id === trip.baseScenarioId)!
    const importedActivities = baseline.days.flatMap((day) => day.activities)
    const sourceRoutes = sourceFile(trip, "routes.json")?.payload as { geometry_status?: string; geometry?: unknown }[] | undefined
    const importedSegments = baseline.days.flatMap((day) => day.legs.flatMap((leg) => leg.segments))

    expect(baseline).toMatchObject({ immutable: true, name: "Maximum plan" })
    expect(importedActivities.map((activity) => activity.id)).toEqual(sourceActivities.map((activity) => activity.id))
    expect(importedActivities.filter((activity) => activity.fixed)).toHaveLength(sourceActivities.filter((activity) => String(activity.priority).toUpperCase() === "LOCK").length)
    expect(trip.places.filter((place) => place.coordinate).every((place) => place.coordinateKind === "representative_point" || place.coordinateKind === "facility_proxy")).toBe(true)
    expect(trip.bookings.every((booking) => booking.status === "planned" && booking.confirmationCode === null)).toBe(true)
    expect(sourceRoutes?.every((route) => route.geometry_status === "not_measured" && !Array.isArray(route.geometry))).toBe(true)
    expect(importedSegments.every((segment) => segment.geometry === null && segment.geometryQuality === "unknown")).toBe(true)
    expect(importedSources.length).toBeLessThanOrEqual(100)
  })

  it("encrypts and restores the latest private trip and all retained source files", async () => {
    const trip = importHokkaidoTripZip(new Uint8Array(await readFile(currentPackagePath!)))
    const plaintext = JSON.stringify({ schemaVersion: 1, activeTripId: trip.id, trips: [trip] })
    const envelope = await encryptPrivateBackup(plaintext, "local-only-test-passphrase")
    const restored = await decryptPrivateBackup(envelope, "local-only-test-passphrase")
    expect(restored).toBe(plaintext)
    expect(new TextEncoder().encode(envelope).byteLength).toBeLessThan(15_000_000)
    expect(JSON.parse(restored).trips[0].legacySource.files).toEqual(trip.legacySource?.files)
  })

  it("identifies exact MLIT rail-corridor candidates for the latest private trip", async () => {
    const trip = importHokkaidoTripZip(new Uint8Array(await readFile(currentPackagePath!)))
    const network = JSON.parse(readFileSync(new URL("../public/data/mlit-hokkaido-rail.json", import.meta.url), "utf8")) as MlitRailNetwork
    const baseline = trip.scenarios.find((scenario) => scenario.id === trip.baseScenarioId)!
    const matches = baseline.days.flatMap((day) => findMlitRailDayRouteCandidates(network, day, trip.places))
    expect(matches.length).toBeGreaterThan(0)
    expect(matches.every(({ candidate }) => candidate.geometry.length > 1 && candidate.sourceUrl === network.sourceUrl && candidate.archiveSha256 === network.archiveSha256)).toBe(true)
  })
})

describe.skipIf(!currentPackagePath || !executionReferencePath)("latest private Hokkaido route research", () => {
  it("attaches V16.71 as source-only reference without changing the itinerary or adding route geometry", async () => {
    const trip = importHokkaidoTripZip(new Uint8Array(await readFile(currentPackagePath!)))
    const baseline = trip.scenarios.find((scenario) => scenario.id === trip.baseScenarioId)!
    const baselineBefore = JSON.stringify(baseline)
    const referenceBytes = new Uint8Array(await readFile(executionReferencePath!))
    const attached = attachHokkaidoReferencePackage(trip, referenceBytes, "Private Hokkaido V16.71 route research.zip")
    const bundle = attached.trip.sourceBundles?.at(-1)
    const routeCsv = bundle?.files.find((file) => file.file === "route_query_queue71.csv")?.payload
    const preview = parseHokkaidoExecutionReference("route_query_queue71.csv", routeCsv)

    expect(attached.addedFiles).toBeGreaterThan(0)
    expect(JSON.stringify(attached.trip.scenarios.find((scenario) => scenario.id === trip.baseScenarioId))).toBe(baselineBefore)
    expect(preview?.rows.length).toBe(25)
    expect(executionRouteGeometryNote(preview?.rows ?? [])).toBe("none")
    expect(attached.trip.scenarios.flatMap((scenario) => scenario.days).flatMap((day) => day.legs.flatMap((leg) => leg.segments)).every((segment) => segment.geometry === null)).toBe(true)
    appStoreSchema.parse({ schemaVersion: 1, activeTripId: attached.trip.id, trips: [attached.trip] })
  })
})

describe.skipIf(!currentPackagePath || !localRouteReferencePath)("private Hokkaido local route geometry", () => {
  it("adds locally generated walking references only to a working scenario and preserves schedule facts", async () => {
    const trip = importHokkaidoTripZip(new Uint8Array(await readFile(currentPackagePath!)))
    const baseline = trip.scenarios.find((scenario) => scenario.id === trip.baseScenarioId)!
    const baselineBefore = JSON.stringify(baseline)
    const bundle = parseLocalRouteReferencePackage(await readFile(localRouteReferencePath!, "utf8"))
    const working = createScenario(trip, "Working plan")
    const workingBefore = structuredClone(working)
    const result = applyLocalRouteReferencePackage(working, bundle)
    const baselineSegments = new Map(baseline.days.flatMap((day) => day.legs.flatMap((leg) => leg.segments.map((segment) => [segment.id, segment] as const))))
    const newReferences = result.scenario.days.flatMap((day) => day.legs.flatMap((leg) => leg.segments)).filter((segment) => segment.geometrySourceUrl === bundle.source.url)

    expect(result.added).toBeGreaterThan(0)
    expect(result.scenario.immutable).toBe(false)
    expect(JSON.stringify(baseline)).toBe(baselineBefore)
    expect(working).toEqual(workingBefore)
    expect(newReferences.every((segment) => segment.mode === "walk" && segment.geometryQuality === "reference" && (segment.geometry?.length ?? 0) > 1)).toBe(true)
    expect(newReferences.every((segment) => {
      const before = baselineSegments.get(segment.id)
      return before && [segment.kind, segment.mode, segment.departure, segment.arrival, segment.durationMinutes, segment.durationStatus, segment.distanceKm, segment.boardAt, segment.exitAt, segment.operatorPolicy, segment.sourceUrl, segment.sourceName].every((value, index) => value === [before.kind, before.mode, before.departure, before.arrival, before.durationMinutes, before.durationStatus, before.distanceKm, before.boardAt, before.exitAt, before.operatorPolicy, before.sourceUrl, before.sourceName][index])
    })).toBe(true)
    expect(routeGeometryCoverage(result.scenario.days).reference).toBeGreaterThan(0)
    const updated = { ...trip, scenarios: [...trip.scenarios, result.scenario], activeScenarioId: result.scenario.id }
    appStoreSchema.parse({ schemaVersion: 1, activeTripId: updated.id, trips: [updated] })
  })
})
