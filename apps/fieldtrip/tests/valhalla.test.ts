import { describe, expect, it, vi } from "vitest"
import type { Segment } from "../src/domain/model"
import {
  attachValhallaGeometryReference,
  decodeValhallaPolyline6,
  requestValhallaRouteReference,
  valhallaRouteUrl,
} from "../src/domain/valhalla"

const testShape = "_y_|fA~numhF_pR_pR"

describe("Valhalla route references", () => {
  it("resolves a configured endpoint without losing a path prefix", () => {
    expect(valhallaRouteUrl("https://router.example/valhalla/")).toBe(
      "https://router.example/valhalla/route"
    )
    expect(valhallaRouteUrl("http://localhost:8002")).toBe(
      "http://localhost:8002/route"
    )
    expect(valhallaRouteUrl("https://router.example/valhalla/route")).toBe(
      "https://router.example/valhalla/route"
    )
  })

  it.each([
    "http://router.example",
    "https://user:secret@router.example",
    "https://router.example?token=secret",
    "https://router.example/#private",
  ])("rejects unsafe configured endpoint %s", (endpoint) => {
    expect(() => valhallaRouteUrl(endpoint)).toThrow()
  })

  it("decodes Valhalla polyline6 into map longitude/latitude order", () => {
    expect(decodeValhallaPolyline6(testShape)).toEqual([
      [-122.4, 37.7],
      [-122.39, 37.71],
    ])
    expect(() => decodeValhallaPolyline6("invalid")).toThrow()
  })

  it("sends coordinates only when explicitly called and keeps route values as references", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          trip: {
            legs: [{ shape: testShape, summary: { time: 900, length: 1.25 } }],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    )

    const result = await requestValhallaRouteReference(
      "https://router.example",
      [-122.4, 37.7],
      [-122.39, 37.71],
      "pedestrian",
      fetcher
    )

    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher).toHaveBeenCalledWith(
      "https://router.example/route",
      expect.objectContaining({ method: "POST" })
    )
    const request = JSON.parse(String(fetcher.mock.calls[0][1]?.body))
    expect(request).toEqual({
      locations: [
        { lon: -122.4, lat: 37.7 },
        { lon: -122.39, lat: 37.71 },
      ],
      costing: "pedestrian",
      units: "kilometers",
      directions_type: "none",
    })
    expect(result).toMatchObject({
      geometry: [
        [-122.4, 37.7],
        [-122.39, 37.71],
      ],
      endpointSnapMeters: { from: 0, to: 0 },
      durationMinutes: 15,
      distanceKm: 1.25,
      endpointUrl: "https://router.example/route",
      model: "pedestrian",
    })
  })

  it("attaches geometry provenance without overwriting the segment's transport or schedule facts", () => {
    const segment: Segment = {
      id: "rail-1",
      kind: "ride" as const,
      mode: "rail" as const,
      fromPlaceId: "station-a",
      toPlaceId: "station-b",
      departure: "09:10",
      arrival: "09:42",
      durationMinutes: 32,
      durationStatus: "verified" as const,
      distanceKm: 24,
      geometry: null,
      geometryQuality: "unknown" as const,
      geometryEndpointSnapMeters: { from: 7, to: 9 },
      boardAt: "Platform 3",
      exitAt: "North exit",
      operatorPolicy: "Fold stroller before boarding",
      sourceUrl: "https://rail.example/timetable",
      sourceName: "Rail operator schedule",
      note: "Keep the current service details.",
    }
    const saved = attachValhallaGeometryReference(segment, {
      geometry: [[139.7, 43.0], [139.8, 43.1]],
      durationMinutes: 19,
      distanceKm: 6.2,
      endpointSnapMeters: { from: 7, to: 9 },
      endpointUrl: "https://router.example/route",
      model: "pedestrian",
    }, { fromPlaceId: "station-a", toPlaceId: "station-b" })

    expect(saved).toMatchObject({
      mode: "rail",
      kind: "ride",
      departure: "09:10",
      arrival: "09:42",
      durationMinutes: 32,
      durationStatus: "verified",
      distanceKm: 24,
      boardAt: "Platform 3",
      exitAt: "North exit",
      operatorPolicy: "Fold stroller before boarding",
      sourceUrl: "https://rail.example/timetable",
      sourceName: "Rail operator schedule",
      geometryQuality: "reference",
      geometrySourceUrl: "https://router.example/route",
      geometrySourceName: "Valhalla route engine",
      geometrySourceModel: "pedestrian",
      geometryDistanceKm: 6.2,
      geometryDurationMinutes: 19,
      geometryEndpointSnapMeters: { from: 7, to: 9 },
    })
  })

  it("rejects a route whose snapped geometry starts more than 120 m from either place", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(
      new Response(
        JSON.stringify({ trip: { legs: [{ shape: testShape, summary: { time: 900, length: 1.25 } }] } }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    ))

    await expect(
      requestValhallaRouteReference(
        "https://router.example",
        [-122.4, 37.7],
        [-122.39, 37.71],
        "pedestrian",
        fetcher
      )
    ).resolves.toMatchObject({ endpointSnapMeters: { from: 0, to: 0 } })

    await expect(
      requestValhallaRouteReference(
        "https://router.example",
        [-122.3, 37.8],
        [-122.39, 37.71],
        "pedestrian",
        fetcher
      )
    ).rejects.toThrow("more than 120 m")
  })

  it("rejects failed or shape-less responses without making up a fallback route", async () => {
    const failed = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("", { status: 503 }))
    await expect(
      requestValhallaRouteReference(
        "https://router.example",
        [-122.4, 37.7],
        [-122.39, 37.71],
        "auto",
        failed
      )
    ).rejects.toThrow("HTTP 503")

    const empty = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ trip: { legs: [{ summary: { time: 120 } }] } }),
          { status: 200 }
        )
      )
    await expect(
      requestValhallaRouteReference(
        "https://router.example",
        [-122.4, 37.7],
        [-122.39, 37.71],
        "auto",
        empty
      )
    ).rejects.toThrow("route shape")
  })
})
