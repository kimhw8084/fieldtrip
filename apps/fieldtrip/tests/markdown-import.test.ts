import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import { calculateDay } from "../src/domain/schedule"
import {
  importMarkdownItinerary,
  inspectMarkdownItinerary,
} from "../src/domain/markdown-import"
import { appStoreSchema } from "../src/domain/schema"

const markdown = `# Alpine family weekend

Date/time local America/Los_Angeles.

| Day | Target window | Activity / transfer | Priority |
| --- | --- | --- | --- |
| 1 Jun 9 | 08:00–09:10 | Rail to the park | P0 |
| 1 | 09:10–10:00 | Walk to the entrance | P1 |
| 1 | after 20:30 | Dinner and hotel | P2 |
| 2 Jun 10 | TBD | Rest day | P1/P2 |
`

describe("Markdown itinerary draft import", () => {
  it("previews a supported itinerary table without importing or inferring facts", () => {
    expect(inspectMarkdownItinerary(markdown)).toEqual({
      suggestedName: "Alpine family weekend",
      suggestedTimezone: "America/Los_Angeles",
      dayCount: 2,
      activityCount: 4,
      firstMonthDay: { month: 6, day: 9 },
    })
  })

  it("imports planned rows locally with dates, source preservation, and unknown route and dwell facts", () => {
    const trip = importMarkdownItinerary(markdown, {
      name: "Alpine family weekend",
      firstDate: "2031-06-09",
      timezone: "America/Los_Angeles",
      fileName: "sample-itinerary.md",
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
      "2031-06-09",
      "2031-06-10",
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
      sourceName: "sample-itinerary.md",
    })
    expect(trip.legacySource?.files[0]).toMatchObject({
      file: "sample-itinerary.md",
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
        timezone: "America/Los_Angeles",
      })
    ).toThrow(/valid trip start date/i)
    expect(() =>
      importMarkdownItinerary(markdown, {
        name: "Trip",
        firstDate: "2031-06-09",
        timezone: "Not/AZone",
      })
    ).toThrow(/valid time zone/i)
    expect(() =>
      importMarkdownItinerary(markdown, {
        name: "Trip",
        firstDate: "2031-06-08",
        timezone: "America/Los_Angeles",
      })
    ).toThrow(/does not match/i)
    expect(() =>
      importMarkdownItinerary("# Missing table\nNo itinerary here.", {
        name: "Trip",
        firstDate: "2031-06-09",
        timezone: "America/Los_Angeles",
      })
    ).toThrow(/no supported itinerary table/i)
  })

  it("keeps imported day order and start-date rollover explicit", () => {
    const yearEnd = `# New year\n\n| Day | Window | Activity | Priority |\n| --- | --- | --- | --- |\n| 1 Dec 31 | 23:00–23:30 | Train | P0 |\n| 2 Jan 1 | 00:10–00:40 | Station | P1 |`
    const trip = importMarkdownItinerary(yearEnd, {
      name: "New year",
      firstDate: "2031-12-31",
      timezone: "America/Los_Angeles",
    })
    expect(trip.scenarios[0].days.map((day) => day.date)).toEqual([
      "2031-12-31",
      "2032-01-01",
    ])
    const outOfOrder = `# Out of order\n\n| Day | Window | Activity | Priority |\n| --- | --- | --- | --- |\n| 2 | TBD | Later | P1 |\n| 1 | TBD | Earlier | P1 |`
    expect(() => inspectMarkdownItinerary(outOfOrder)).toThrow(
      /chronological order/i
    )
  })

  it("respects an explicit flexible note and preserves a protected nap window", () => {
    const source = `# Flexible arrival plan\n\n| Day | Window | Activity | Priority |\n| --- | --- | --- | --- |\n| 1 Jun 9 | 18:00–19:00 | Arrival-night festival | P0; flexible due to arrival\n| 2 Jun 10 | 15:00–16:00 | Protected indoor nap and rest | P0 |`
    const trip = importMarkdownItinerary(source, {
      name: "Flexible arrival plan",
      firstDate: "2031-06-09",
      timezone: "America/Los_Angeles",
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
