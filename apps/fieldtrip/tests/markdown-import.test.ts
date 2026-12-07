import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import { calculateDay, dropFirstActivities } from "../src/domain/schedule"
import {
  importMarkdownItinerary,
  inspectMarkdownItinerary,
} from "../src/domain/markdown-import"
import { appStoreSchema } from "../src/domain/schema"
import { createScenario, setActivityStatus } from "../src/domain/scenarios"

const markdown = `# Alpine family weekend

Date/time local Asia/Tokyo.

| Day | Target window | Activity / transfer | Priority |
| --- | --- | --- | --- |
| 1 Mar 14 | 08:00–09:10 | Rail to the park | P0 |
| 1 | 09:10–10:00 | Walk to the entrance | P1 |
| 1 | after 20:30 | Dinner and hotel | P2 |
| 2 Mar 15 | TBD | Rest day | P1/P2 |
`

const sectionedMarkdown = `# Example city break

## 3/10 Park day
|시간|수단|경험/행동|
|---|---|---|
|08:00–08:25|walk|Walk to the park entrance|
|08:25–09:10|view|Family garden visit|

## 3/11 Easy morning
|시간|수단|경험/행동|
|---|---|---|
|09:00–10:00|meal|Breakfast near the hotel|
`

describe("Markdown itinerary draft import", () => {
  it("previews a supported itinerary table without importing or inferring facts", () => {
    expect(inspectMarkdownItinerary(markdown)).toEqual({
      suggestedName: "Alpine family weekend",
      suggestedTimezone: "Asia/Tokyo",
      dayCount: 2,
      activityCount: 4,
      firstMonthDay: { month: 3, day: 14 },
    })
  })

  it("imports planned rows locally with dates, source preservation, and unknown route and dwell facts", () => {
    const trip = importMarkdownItinerary(markdown, {
      name: "Alpine family weekend",
      firstDate: "2030-03-14",
      timezone: "Asia/Tokyo",
      fileName: "sample-plan.md",
      now: new Date("2026-11-27T12:00:00.000Z"),
    })
    const baseline = trip.scenarios[0]
    const entries = baseline.days.flatMap((day) => day.activities)
    expect(
      appStoreSchema.safeParse({
        schemaVersion: 1,
        activeTripId: trip.id,
        trips: [trip],
      }).success
    ).toBe(true)
    expect(baseline.immutable).toBe(true)
    expect(baseline.days.map((day) => day.date)).toEqual([
      "2030-03-14",
      "2030-03-15",
    ])
    expect(entries.map((entry) => entry.priority)).toEqual([
      "core",
      "strong",
      "optional",
      "strong",
    ])
    expect(entries.map((entry) => entry.kind)).toEqual([
      "transport",
      "transport",
      "meal",
      "rest",
    ])
    expect(entries[0]).toMatchObject({
      targetStart: "08:00",
      targetEnd: "09:10",
      timeStatus: "planned",
      durationMinutes: null,
      fixed: false,
      placeId: null,
    })
    expect(entries[2]).toMatchObject({
      targetStart: "20:30",
      targetEnd: null,
      targetTimeText: "after 20:30",
      durationMinutes: null,
      timeStatus: "planned",
    })
    expect(
      entries.every(
        (entry) =>
          entry.durationMinutes === null && !entry.fixed && !entry.transport
      )
    ).toBe(true)
    expect(trip.places).toEqual([])
    expect(trip.bookings).toEqual([])
    expect(trip.costs).toEqual([])
    expect(trip.evidence[0]).toMatchObject({
      status: "planned",
      sourceUrl: null,
      sourceName: "sample-plan.md",
    })
    expect(trip.legacySource?.files[0]).toMatchObject({
      file: "sample-plan.md",
      sha256: createHash("sha256").update(markdown).digest("hex"),
      payload: markdown,
    })
    expect(
      calculateDay(baseline.days[0]).issues.some(
        (issue) =>
          issue.code === "missing_leg" || issue.code === "route_unknown"
      )
    ).toBe(true)
    expect(
      calculateDay(baseline.days[0]).issues.some(
        (issue) => issue.code === "dwell_unknown"
      )
    ).toBe(true)
  })

  it("requires a user-chosen year, valid zone, and calendar-aligned start date", () => {
    expect(() =>
      importMarkdownItinerary(markdown, {
        name: "Trip",
        firstDate: "",
        timezone: "Asia/Tokyo",
      })
    ).toThrow(/valid trip start date/i)
    expect(() =>
      importMarkdownItinerary(markdown, {
        name: "Trip",
        firstDate: "2030-03-14",
        timezone: "Not/AZone",
      })
    ).toThrow(/valid time zone/i)
    expect(() =>
      importMarkdownItinerary(markdown, {
        name: "Trip",
        firstDate: "2030-03-13",
        timezone: "Asia/Tokyo",
      })
    ).toThrow(/does not match/i)
    expect(() =>
      importMarkdownItinerary("# Missing table\nNo itinerary here.", {
        name: "Trip",
        firstDate: "2030-03-14",
        timezone: "Asia/Tokyo",
      })
    ).toThrow(/no supported itinerary table/i)
  })

  it("keeps imported day order and start-date rollover explicit", () => {
    const yearEnd = `# New year\n\n| Day | Window | Activity | Priority |\n| --- | --- | --- | --- |\n| 1 Dec 31 | 23:00–23:30 | Train | P0 |\n| 2 Jan 1 | 00:10–00:40 | Station | P1 |`
    const trip = importMarkdownItinerary(yearEnd, {
      name: "New year",
      firstDate: "2030-12-31",
      timezone: "Asia/Tokyo",
    })
    expect(trip.scenarios[0].days.map((day) => day.date)).toEqual([
      "2030-12-31",
      "2031-01-01",
    ])
    const outOfOrder = `# Out of order\n\n| Day | Window | Activity | Priority |\n| --- | --- | --- | --- |\n| 2 | TBD | Later | P1 |\n| 1 | TBD | Earlier | P1 |`
    expect(() => inspectMarkdownItinerary(outOfOrder)).toThrow(
      /chronological order/i
    )
  })

  it("imports dated heading and mode tables without inventing priority or route facts", () => {
    expect(inspectMarkdownItinerary(sectionedMarkdown)).toEqual({
      suggestedName: "Example city break",
      suggestedTimezone: null,
      dayCount: 2,
      activityCount: 3,
      firstMonthDay: { month: 3, day: 10 },
    })
    const trip = importMarkdownItinerary(sectionedMarkdown, {
      name: "Example city break",
      firstDate: "2030-03-10",
      timezone: "Asia/Tokyo",
    })
    const [first, second] = trip.scenarios[0].days
    expect(first).toMatchObject({ date: "2030-03-10", label: "Park day" })
    expect(second).toMatchObject({ date: "2030-03-11", label: "Easy morning" })
    expect(first.activities[0]).toMatchObject({
      title: "Walk to the park entrance",
      kind: "transport",
      priority: "optional",
      priorityEvidenceStatus: "unknown",
      targetStart: "08:00",
      targetEnd: "08:25",
      placeId: null,
      durationMinutes: null,
    })
    expect(first.activities[0].segments).toHaveLength(1)
    expect(first.activities[0].segments?.[0]).toMatchObject({
      mode: "walk",
      kind: "walk",
      fromPlaceId: null,
      toPlaceId: null,
      durationMinutes: null,
      geometry: null,
      geometryQuality: "unknown",
    })
    expect(first.activities[1].segments).toBeUndefined()
    expect(first.activities[1].priorityEvidenceStatus).toBe("unknown")
    expect(second.activities[0]).toMatchObject({ kind: "meal", priorityEvidenceStatus: "unknown" })
    expect(second.activities[0].segments).toBeUndefined()
    expect(dropFirstActivities(first).map((activity) => activity.id)).toEqual([])
    expect(() => setActivityStatus(createScenario(trip, "Review"), first.activities[0].id, "skipped")).toThrow(/unknown-priority/i)
    expect(trip.places).toEqual([])
    expect(first.legs).toEqual([])
    expect(trip.legacySource?.files[0].payload).toBe(sectionedMarkdown)
  })

  it("retains only unambiguous source-arrow endpoints as unresolved places", () => {
    const source = `# Rail weekend\n\n## 3/10 City day\n|Time|Mode|Activity|\n|---|---|---|\n|08:00–09:00|train|Central Station → Riverside Park (planned route)|\n|09:10–10:00|walk|Park Entrance -> Museum, via the east gate|\n|10:10–11:00|bus|North Stop → Transfer Point → South Stop|`
    const trip = importMarkdownItinerary(source, {
      name: "Rail weekend",
      firstDate: "2030-03-10",
      timezone: "Asia/Tokyo",
      fileName: "rail-weekend.md",
    })
    const [first, second, ambiguous] = trip.scenarios[0].days[0].activities
    expect(trip.places.map((place) => place.name)).toEqual([
      "Central Station",
      "Riverside Park",
      "Park Entrance",
      "Museum",
    ])
    expect(trip.places.every((place) => place.coordinate === null && place.address === null)).toBe(true)
    expect(trip.places.every((place) => place.evidence[0]?.status === "planned" && place.evidence[0]?.field === "source_endpoint_name")).toBe(true)
    expect(first.segments?.[0]).toMatchObject({
      mode: "rail",
      fromPlaceId: trip.places[0].id,
      toPlaceId: trip.places[1].id,
      geometry: null,
      geometryQuality: "unknown",
    })
    expect(second.segments?.[0]).toMatchObject({
      mode: "walk",
      fromPlaceId: trip.places[2].id,
      toPlaceId: trip.places[3].id,
    })
    expect(ambiguous.segments?.[0]).toMatchObject({ fromPlaceId: null, toPlaceId: null })
  })

  it("does not turn a transport phrase into a place and keeps the named destination", () => {
    const source = `# Otaru day\n\n## 2/12 Aquarium\n|Time|Mode|Activity|Priority|\n|---|---|---|---|\n|08:45–10:30|jr|JR 해안열차·10:00 평일 버스 목표 또는 예약차 → 오타루 수족관|P1|`
    const trip = importMarkdownItinerary(source, {
      name: "Otaru day",
      firstDate: "2030-02-12",
      timezone: "Asia/Tokyo",
    })
    const [activity] = trip.scenarios[0].days[0].activities
    expect(trip.places.map((place) => place.name)).toEqual(["오타루 수족관"])
    expect(activity.segments?.[0]).toMatchObject({
      mode: "rail",
      fromPlaceId: null,
      toPlaceId: trip.places[0].id,
      geometry: null,
      geometryQuality: "unknown",
    })
  })

  it("preserves explicit location and address columns without inferring missing place facts", () => {
    const source = `# Addressed city day\n\n| Day | Window | Activity | Priority | Location | Street Address |\n| --- | --- | --- | --- | --- | --- |\n| 1 Mar 14 | 09:00–10:00 | Visit the tower | P1 | Clock Tower | 1 North Street, Sapporo |`
    const trip = importMarkdownItinerary(source, {
      name: "Addressed city day",
      firstDate: "2030-03-14",
      timezone: "Asia/Tokyo",
      fileName: "city-day.md",
      now: new Date("2030-01-01T12:00:00.000Z"),
    })
    const place = trip.places[0]
    const activity = trip.scenarios[0].days[0].activities[0]
    expect(place).toMatchObject({ name: "Clock Tower", address: "1 North Street, Sapporo", coordinate: null })
    expect(place.evidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: "address", status: "planned", sourceName: "city-day.md" }),
    ]))
    expect(activity.placeId).toBe(place.id)
  })

  it("respects an explicit flexible note and preserves a protected nap window", () => {
    const source = `# Flexible arrival plan\n\n| Day | Window | Activity | Priority |\n| --- | --- | --- | --- |\n| 1 Mar 14 | 18:00–19:00 | Arrival-night event | P0; flexible due to arrival\n| 2 Mar 15 | 15:00–16:00 | Protected indoor nap and rest | P0 |`
    const trip = importMarkdownItinerary(source, {
      name: "Flexible arrival plan",
      firstDate: "2030-03-14",
      timezone: "Asia/Tokyo",
    })
    expect(trip.scenarios[0].days[0].activities[0]).toMatchObject({
      priority: "strong",
      targetStart: "18:00",
      timeStatus: "planned",
    })
    expect(trip.scenarios[0].days[0].activities[0].reason).toContain(
      "flexible due to arrival"
    )
    expect(trip.scenarios[0].days[1].protectedWindows).toEqual([
      {
        start: "15:00",
        end: "16:00",
        kind: "nap",
        label: "Protected indoor nap and rest",
      },
    ])
  })
})
