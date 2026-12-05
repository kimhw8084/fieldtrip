import { describe, expect, it, vi } from "vitest"
import type { Place } from "../src/domain/model"
import { applyPlaceCoordinateCandidate, findPlaceResolutionCandidates, parsePlaceResolutionCandidates, placeResolverSearchUrl } from "../src/domain/place-resolution"

function place(values: Partial<Place> = {}): Place {
  return {
    id: "place-a", name: "Example station", localName: "例駅", coordinate: null, coordinateKind: null,
    address: "Example city", sourceUrl: null, evidence: [],
    familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null },
    photoIds: [], ...values,
  }
}

describe("optional place coordinate resolution", () => {
  it("requires an explicit trusted endpoint and rejects credentials or unsafe transport", () => {
    expect(placeResolverSearchUrl("https://geo.example/nominatim", "Example station Example city", "en")).toContain("/nominatim/search?")
    expect(() => placeResolverSearchUrl("http://geo.example", "Example station")).toThrow(/HTTPS/)
    expect(() => placeResolverSearchUrl("https://user:secret@geo.example", "Example station")).toThrow(/credentials/)
    expect(() => placeResolverSearchUrl("https://geo.example", "  ")).toThrow(/name or address/)
  })

  it("sends only place name, local name, and address to the configured resolver", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify([{
      osm_type: "node", osm_id: 123, lon: "-122.67", lat: "45.52", display_name: "Example station, Example city",
      category: "railway", type: "station",
    }]), { status: 200, headers: { "content-type": "application/json" } }))
    const results = await findPlaceResolutionCandidates("http://localhost:8080", place(), "ja", fetcher)
    const requestUrl = new URL(String(fetcher.mock.calls[0][0]))
    expect(requestUrl.searchParams.get("q")).toBe("Example station 例駅 Example city")
    expect(requestUrl.searchParams.get("format")).toBe("jsonv2")
    expect(requestUrl.searchParams.get("limit")).toBe("5")
    expect(requestUrl.searchParams.get("accept-language")).toBe("ja")
    expect(results[0]).toMatchObject({ coordinate: [-122.67, 45.52], sourceUrl: "https://www.openstreetmap.org/node/123" })
  })

  it("drops invalid result rows and records selected coordinates as unverified representative points", () => {
    const results = parsePlaceResolutionCandidates([
      { osm_type: "node", osm_id: 5, lon: 141.35, lat: 43.06, display_name: "Example station" },
      { osm_type: "node", osm_id: 6, lon: 400, lat: 43, display_name: "Invalid point" },
      { osm_type: "other", osm_id: 7, lon: 141, lat: 43, display_name: "Invalid object" },
    ])
    expect(results).toHaveLength(1)
    const saved = applyPlaceCoordinateCandidate(place(), results[0], "2026-12-05T12:00:00.000Z")
    expect(saved).toMatchObject({ coordinate: [141.35, 43.06], coordinateKind: "representative_point" })
    expect(saved.evidence[0]).toMatchObject({ status: "unverified", field: "coordinate", sourceUrl: results[0].sourceUrl })
    expect(() => applyPlaceCoordinateCandidate(place({ coordinate: [141, 43] }), results[0])).toThrow(/protected/)
  })
})
