import { describe, expect, it } from "vitest"
import { parseHokkaidoMealResearch } from "../src/domain/hokkaido-meal-research"

describe("Hokkaido meal research dossier", () => {
  it("keeps source options as research and preserves family, hours, route, and price notes", () => {
    const dossier = parseHokkaidoMealResearch([{
      date: "2031-06-01", time: "12:10–12:45", slot: "D1L", label: "Lunch", area: "Station", meal_type: "meal",
      gate: "Use only if the bus arrives on time.", blocked: [{ name: "Closed venue", reason: "Calendar conflict" }],
      candidates: [{
        id: "venue-1", name: "Example café", status: "CONDITIONAL_QUEUE", review_status: "Individual review required",
        route_status: "Walking path not measured", signature: "Warm seating", family: "Confirm infant chair", hours: "Listed hours vary",
        approach: "Step-free entrance unknown", tradeoff: "Queue may exceed buffer", note: "Do not use as a fixed event", why: "Near the route",
        map: "https://maps.example/place", review_url: "http://insecure.example/reviews", sources: ["https://operator.example/venue", "javascript:alert(1)"],
        menus: [{ item: "Soup", yen: 1200, condition: "Menu observation", source: "https://operator.example/menu" }, { item: "Bad", yen: -100, source: "javascript:alert(1)" }],
      }],
    }])

    expect(dossier).not.toBeNull()
    expect(dossier).toMatchObject({ candidateCount: 1, sourceLinkedCandidateCount: 1 })
    expect(dossier?.slots[0]).toMatchObject({ date: "2031-06-01", area: "Station", gate: "Use only if the bus arrives on time.", blocked: [{ name: "Closed venue", reason: "Calendar conflict" }] })
    expect(dossier?.slots[0].candidates[0]).toMatchObject({
      status: "CONDITIONAL_QUEUE", reviewStatus: "Individual review required", routeStatus: "Walking path not measured",
      family: "Confirm infant chair", hours: "Listed hours vary", approach: "Step-free entrance unknown",
      sourceUrls: ["https://operator.example/venue"], mapUrl: "https://maps.example/place", reviewUrl: null,
      menuNotes: [
        { item: "Soup", yen: 1200, condition: "Menu observation", sourceUrl: "https://operator.example/menu" },
        { item: "Bad", yen: null, condition: null, sourceUrl: null },
      ],
    })
  })

  it("does not produce a dossier for malformed or oversized input", () => {
    expect(parseHokkaidoMealResearch(null)).toBeNull()
    expect(parseHokkaidoMealResearch({ slots: [] })).toBeNull()
    expect(parseHokkaidoMealResearch(Array.from({ length: 101 }, () => ({})))).toBeNull()
  })

  it("consolidates duplicate time windows and preserves distinct source notes and options", () => {
    const dossier = parseHokkaidoMealResearch([
      {
        date: "2031-06-01", time: "12:10–12:45", slot: "D1L-a", label: "Lunch", area: "Station", meal_type: "meal",
        gate: "Keep the bus buffer.", candidates: [{
          id: "candidate-a", name: "Example café", status: "CONDITIONAL_QUEUE", signature: "Warm seating",
          hours: "Hours vary.", why: "Near the station.", sources: ["https://operator.example/venue"],
        }],
      },
      {
        date: "2031-06-01", time: "12:10–12:45", slot: "D1L-b", label: "Lunch", area: " Station ", meal_type: "meal",
        gate: "Only if the bus is on time.", candidates: [{
          id: "candidate-b", name: "Example café", status: "CONDITIONAL_QUEUE", signature: "Warm seating",
          family: "Infant chair unconfirmed.", why: "Near the station.", sources: ["https://family.example/visit"],
        }, { id: "candidate-c", name: "Example bakery", status: "CANDIDATE_UNKNOWN" }],
      },
    ])

    expect(dossier).toMatchObject({ sourceSlotCount: 2, candidateCount: 2, sourceLinkedCandidateCount: 1 })
    expect(dossier?.slots).toHaveLength(1)
    expect(dossier?.slots[0]).toMatchObject({
      sourceRecordCount: 2,
      gate: "Keep the bus buffer. · Only if the bus is on time.",
    })
    expect(dossier?.slots[0].candidates).toHaveLength(2)
    expect(dossier?.slots[0].candidates[0]).toMatchObject({
      hours: "Hours vary.",
      family: "Infant chair unconfirmed.",
      why: "Near the station.",
      sourceUrls: ["https://operator.example/venue", "https://family.example/visit"],
    })
  })
})
