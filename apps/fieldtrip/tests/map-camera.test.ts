import { describe, expect, it } from "vitest"
import type { DayPlan } from "../src/domain/model"
import { selectedRouteCoordinates } from "../src/domain/map-camera"

const day = {
  id: "day-1",
  legs: [{
    id: "rail-leg",
    segments: [{ geometry: [[141.35, 43.06], [141.4, 43.08]] }],
  }],
  activities: [{
    id: "destination",
    segments: [{ geometry: [[141.2, 43], [141.25, 43.02]] }],
  }],
} as DayPlan

describe("selected route camera geometry", () => {
  it("uses the selected leg ahead of the destination activity", () => {
    expect(selectedRouteCoordinates([day], "rail-leg", "destination")).toEqual([[141.35, 43.06], [141.4, 43.08]])
  })

  it("uses a selected activity route when no leg is selected", () => {
    expect(selectedRouteCoordinates([day], null, "destination")).toEqual([[141.2, 43], [141.25, 43.02]])
  })

  it("fits every subsegment without joining gaps between them", () => {
    const multiSegmentDay = {
      ...day,
      legs: [{ id: "multi", segments: [
        { id: "rail-segment", mode: "rail", geometry: [[141.0, 43.0], [141.1, 43.1]], kind: "ride", geometryQuality: "reference" },
        { id: "walk-segment", mode: "walk", geometry: [[141.6, 43.6], [141.7, 43.7]], kind: "walk", geometryQuality: "verified" },
      ] }],
    } as unknown as DayPlan

    expect(selectedRouteCoordinates([multiSegmentDay], "multi", null)).toEqual([
      [141.0, 43.0], [141.1, 43.1], [141.6, 43.6], [141.7, 43.7],
    ])
    expect(selectedRouteCoordinates([multiSegmentDay], "multi", null, "walk-segment")).toEqual([
      [141.6, 43.6], [141.7, 43.7],
    ])
    expect(selectedRouteCoordinates([multiSegmentDay], "multi", null, "walk-segment", new Set(["rail"]))).toEqual([
      [141.0, 43.0], [141.1, 43.1],
    ])
  })

  it("ignores invalid coordinates and leaves unknown geometry unfitted", () => {
    const invalidDay = {
      ...day,
      legs: [{ id: "bad-leg", segments: [{ geometry: [[999, 43], [141.35, 43.06]] }] }],
      activities: [{ id: "unknown", segments: [{ geometry: null }] }],
    } as unknown as DayPlan

    expect(selectedRouteCoordinates([invalidDay], "bad-leg", null)).toBeNull()
    expect(selectedRouteCoordinates([invalidDay], null, "unknown")).toBeNull()
  })
})
