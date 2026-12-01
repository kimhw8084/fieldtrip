import { describe, expect, it } from "vitest"
import { buildOperatorSchedule, operatorScheduleInputFor, type OperatorScheduleInput } from "../src/domain/operator-schedule"
import { appStoreSchema } from "../src/domain/schema"
import type { Activity } from "../src/domain/model"

const input = (values: Partial<OperatorScheduleInput> = {}): OperatorScheduleInput => ({
  departure: "09:40",
  arrival: "09:58",
  durationMinutes: "18",
  boardAt: "North Harbor Transit Center · bay 4",
  exitAt: "Riverside Market",
  fareNote: "$4 each way; household total not calculated.",
  operatorPolicy: "Static fixture timetable; check current service before travel.",
  status: "verified",
  sourceUrl: "https://transit.example.org/timetable-winter.pdf",
  sourceName: "Synthetic Transit Authority · fixture timetable",
  fareSourceUrl: "https://transit.example.org/fare-table.pdf",
  fareSourceName: "Synthetic Transit Authority · fixture fare table",
  checkedOn: "2026-11-30",
  validUntil: "2027-02-10",
  ...values,
})

describe("operator timetable facts", () => {
  it("creates field-level evidence while keeping blank values explicitly unknown", () => {
    const result = buildOperatorSchedule(input({ arrival: "", exitAt: "" }), () => "fixture")
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.schedule).toMatchObject({ departure: "09:40", arrival: null, durationMinutes: 18, exitAt: null })
    expect(result.evidence).toHaveLength(7)
    expect(result.evidence.find((item) => item.field === "transport.schedule.departure")).toMatchObject({ status: "verified", sourceUrl: input().sourceUrl, observedAt: "2026-11-30T12:00:00.000Z" })
    expect(result.evidence.find((item) => item.field === "transport.schedule.arrival")).toMatchObject({ status: "unknown", sourceUrl: null, observedAt: null })
    expect(result.evidence.find((item) => item.field === "transport.schedule.fareNote")).toMatchObject({ sourceUrl: input().fareSourceUrl, sourceName: input().fareSourceName })
  })

  it("rejects credentials, invalid local times, incomplete verified sources, and reversed dates", () => {
    expect(buildOperatorSchedule(input({ sourceUrl: "https://user:secret@example.com/timetable" })).ok).toBe(false)
    expect(buildOperatorSchedule(input({ departure: "25:61" })).ok).toBe(false)
    expect(buildOperatorSchedule(input({ sourceUrl: "", checkedOn: "" })).ok).toBe(false)
    expect(buildOperatorSchedule(input({ status: "planned", sourceUrl: "" })).ok).toBe(false)
    expect(buildOperatorSchedule(input({ checkedOn: "2027-02-10", validUntil: "2027-02-09" })).ok).toBe(false)
  })

  it("round-trips through the application schema without inferring route geometry or live service", () => {
    const result = buildOperatorSchedule(input(), () => "fixture")
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const transport: NonNullable<Activity["transport"]> = {
      mode: "bus", fromPlaceId: "station", toPlaceId: "aquarium", geometryQuality: "unknown",
      boardAt: null, exitAt: null, operatorPolicy: null, sourceUrl: null, sourceName: null, navigationUrl: null,
      operatorSchedule: result.schedule,
    }
    const parsed = appStoreSchema.parse({
      schemaVersion: 1,
      activeTripId: "fixture-trip",
      trips: [{
        id: "fixture-trip", name: "Fixture", timezone: "Asia/Tokyo", locale: "en", archived: false, createdAt: "2026-11-30T00:00:00.000Z",
        baseScenarioId: "baseline", activeScenarioId: "baseline", places: [], bookings: [], costs: [], evidence: result.evidence,
        scenarios: [{
          id: "baseline", name: "Maximum plan", parentScenarioId: null, createdAt: "2026-11-30T00:00:00.000Z", immutable: true, edits: [],
          days: [{
            id: "day", date: "2027-02-11", label: "Day 1", startTime: null, endTime: null, protectedWindows: [], lastDeparture: null, legs: [],
            activities: [{
              id: "bus", placeId: null, title: "Bus", localTitle: null, kind: "transport", priority: "core", status: "planned",
              targetStart: "09:40", targetEnd: "10:10", targetTimeText: null, timeStatus: "planned", durationMinutes: 30, delayMinutes: 0,
              fixed: false, fixedReason: null, openingWindow: null, dependencies: [], evidenceIds: result.evidence.map((item) => item.id),
              branchKind: "main", reason: "", notes: "", transport,
            }],
          }],
        }],
      }],
    })
    const saved = parsed.trips[0].scenarios[0].days[0].activities[0].transport!
    expect(saved.operatorSchedule).toEqual(result.schedule)
    expect(saved.geometryQuality).toBe("unknown")
    expect(saved.serviceStatus).toBeUndefined()
    expect(operatorScheduleInputFor(saved.operatorSchedule, parsed.trips[0].evidence)).toMatchObject({ departure: "09:40", arrival: "09:58", status: "verified", fareSourceUrl: input().fareSourceUrl })
  })
})
