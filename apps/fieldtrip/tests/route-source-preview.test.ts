import { describe, expect, it } from "vitest"
import { parseRouteSourcePreview } from "../src/domain/route-source-preview"

describe("field-book route source preview", () => {
  it("keeps source labels and links separate from geometry, freshness, and itinerary facts", () => {
    const preview = parseRouteSourcePreview([
      {
        id: "private-source-row-id",
        title: "Synthetic station connection",
        t: "Source time label",
        mode: "rail",
        travelmode: "transit",
        origin: "Synthetic origin",
        destination: "Synthetic destination",
        plan: "Check the operator timetable before travel.",
        budget: "Fare not verified",
        notes: "No schedule confirmation.",
        url: "https://www.google.com/maps/dir/?api=1&origin=synthetic&destination=synthetic",
        official: "https://transit.example/route",
        embed: "<iframe>not rendered</iframe>",
      },
    ])

    expect(preview).toMatchObject({
      includesGeometry: false,
      includesSourceDate: false,
    })
    expect(preview?.rows).toEqual([
      {
        title: "Synthetic station connection",
        timeLabel: "Source time label",
        origin: "Synthetic origin",
        destination: "Synthetic destination",
        modeLabel: "rail",
        travelModeLabel: "transit",
        plan: "Check the operator timetable before travel.",
        budget: "Fare not verified",
        notes: "No schedule confirmation.",
        directionsUrl:
          "https://www.google.com/maps/dir/?api=1&origin=synthetic&destination=synthetic",
        sourceUrl: "https://transit.example/route",
      },
    ])
  })

  it("accepts only HTTPS links and refuses other route schemas", () => {
    const preview = parseRouteSourcePreview({
      routes: [
        {
          origin: "Origin",
          destination: "Destination",
          travelmode: "transit",
          url: "javascript:alert(1)",
          official: "http://example.com",
        },
        {
          origin: "Origin 2",
          destination: "Destination 2",
          travelmode: "transit",
          url: "https://user:password@maps.example/route",
          official: "https://maps.example/route?access_token=synthetic",
        },
      ],
    })
    expect(
      preview?.rows.every((row) => !row.directionsUrl && !row.sourceUrl)
    ).toBe(true)
    expect(
      parseRouteSourcePreview([
        {
          id: "known-schema",
          from: "origin-id",
          to: "destination-id",
          geometry: [
            [1, 2],
            [3, 4],
          ],
        },
      ])
    ).toBeNull()
  })

  it("reports geometry fields without interpreting them as map-ready routes", () => {
    const preview = parseRouteSourcePreview([
      {
        origin: "Origin",
        destination: "Destination",
        travelmode: "transit",
        geometry: {
          type: "LineString",
          coordinates: [
            [139.7, 35.6],
            [139.8, 35.7],
          ],
        },
      },
    ])
    expect(preview?.includesGeometry).toBe(true)
    expect(preview?.rows[0]).not.toHaveProperty("geometry")
  })

  it("recognizes source freshness dates without treating them as verification", () => {
    const preview = parseRouteSourcePreview([
      {
        origin: "Origin",
        destination: "Destination",
        travelmode: "transit",
        checkedAt: "2026-11-29",
      },
    ])
    expect(preview?.includesSourceDate).toBe(true)
  })
})
