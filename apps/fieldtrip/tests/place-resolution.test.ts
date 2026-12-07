import { describe, expect, it, vi } from "vitest"
import type { Place } from "../src/domain/model"
import { applyPlaceCoordinateCandidate, automaticPlaceResolutionCandidate, buildPlaceResolutionJobs, findPlaceResolutionCandidates, isPlaceResolutionJobCurrent, parsePlaceResolutionCandidates, placeResolutionBiasRevision, placeResolutionCacheKey, placeResolutionMatch, placeResolutionRevision, placeResolverSearchUrl, readPlaceResolutionCache, writePlaceResolutionCache } from "../src/domain/place-resolution"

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

  it("uses a nearby geographic viewbox as a soft search bias", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("[]", { status: 200 }))
    await findPlaceResolutionCandidates("http://localhost:8080", place(), "ja", fetcher, { geographicBias: [141.35, 43.06] })
    const requestUrl = new URL(String(fetcher.mock.calls[0][0]))
    expect(requestUrl.searchParams.get("viewbox")).toBe("141.1,43.31,141.6,42.81")
    expect(requestUrl.searchParams.has("bounded")).toBe(false)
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

  it("rejects null, empty, whitespace, and malformed geocoder coordinates instead of coercing them to zero", () => {
    const candidates = parsePlaceResolutionCandidates([
      { osm_type: "node", osm_id: 1, lon: null, lat: 43, display_name: "Null longitude" },
      { osm_type: "node", osm_id: 2, lon: "", lat: "43", display_name: "Empty longitude" },
      { osm_type: "node", osm_id: 3, lon: " ", lat: "43", display_name: "Whitespace longitude" },
      { osm_type: "node", osm_id: 4, lon: "east", lat: "43", display_name: "Malformed longitude" },
      { osm_type: "node", osm_id: 5, lon: "0", lat: "0", display_name: "Valid equator point" },
    ])
    expect(candidates.map((item) => item.osmId)).toEqual([5])
    expect(candidates[0].coordinate).toEqual([0, 0])
  })

  it("deduplicates identical multilingual place lookups while retaining every source place", () => {
    const duplicate = place({ id: "place-b" })
    const jobs = buildPlaceResolutionJobs([place(), duplicate], new Map([
      ["place-a", [141.35, 43.06]], ["place-b", [141.35, 43.06]],
    ]))
    expect(jobs).toHaveLength(1)
    expect(jobs[0].placeIds).toEqual(["place-a", "place-b"])
    expect(jobs[0].queries).toContain("Example station Example city")
    expect(jobs[0].queries).toContain("例駅 Example city")
  })

  it("does not merge identical names whose geographic contexts differ and has no 20-place discovery cap", () => {
    const similar = place({ id: "place-b" })
    const jobs = buildPlaceResolutionJobs([place(), similar], new Map([
      ["place-a", [141.35, 43.06]], ["place-b", [141.351, 43.061]],
    ]))
    expect(jobs).toHaveLength(2)
    const many = Array.from({ length: 27 }, (_, index) => place({ id: `place-${index}`, name: `Venue ${index}` }))
    expect(buildPlaceResolutionJobs(many)).toHaveLength(27)
  })

  it("queries source-provided map aliases and uses them for conservative candidate matching", () => {
    const sourced = place({ legacySource: { source: { map_query: "札幌市時計台", name_en: "Sapporo Clock Tower" } } })
    const job = buildPlaceResolutionJobs([sourced])[0]
    const aliasCandidate = parsePlaceResolutionCandidates([{ osm_type: "node", osm_id: 93, lon: 141.35, lat: 43.06, display_name: "札幌市時計台, Sapporo" }])[0]
    expect(job.queries).toContain("札幌市時計台")
    expect(job.queries).toContain("Sapporo Clock Tower")
    expect(placeResolutionMatch(job.place, aliasCandidate)).toBe("strong")
  })

  it("keeps similarly named locations separate when geographic context differs", () => {
    const other = place({ id: "place-b", address: "Another city" })
    const jobs = buildPlaceResolutionJobs([place(), other], new Map([
      ["place-a", [141.35, 43.06]], ["place-b", [140.87, 43.18]],
    ]))
    expect(jobs).toHaveLength(2)
  })

  it("labels match strength conservatively and binds a candidate to a coordinate-field revision", () => {
    const exact = parsePlaceResolutionCandidates([{ osm_type: "node", osm_id: 5, lon: 141.35, lat: 43.06, display_name: "例駅, Example city" }])[0]
    const ambiguous = { ...exact, osmId: 6, displayName: "Example city, Japan" }
    expect(placeResolutionMatch(place(), exact)).toBe("strong")
    expect(placeResolutionMatch(place(), ambiguous)).toBe("weak")
    expect(placeResolutionRevision(place())).not.toBe(placeResolutionRevision(place({ name: "Different name" })))
    expect(placeResolutionRevision(place({ legacySource: { source: { map_query: "別の地名" } } })))
      .not.toBe(placeResolutionRevision(place({ legacySource: { source: { map_query: "別の検索名" } } })))
  })

  it("discards searches when their known-neighbor location context changes", () => {
    const target = place()
    const bias: [number, number] = [141.35, 43.06]
    const job = buildPlaceResolutionJobs([target], new Map([[target.id, bias]]))[0]
    const expected = new Map([[target.id, placeResolutionRevision(target)]])
    const current = new Map(expected)
    expect(isPlaceResolutionJobCurrent(job, expected, current, new Map([[target.id, bias]]))).toBe(true)
    expect(isPlaceResolutionJobCurrent(job, expected, current, new Map([[target.id, [141.36, 43.06]]]))).toBe(false)
    expect(placeResolutionBiasRevision(bias)).not.toBe(placeResolutionBiasRevision([141.36, 43.06]))
  })

  it("does not treat a longer venue name as a strong match for a shorter place alias", () => {
    const broadPlace = place({ name: "Sapporo" })
    const longerName = parsePlaceResolutionCandidates([{ osm_type: "node", osm_id: 7, lon: 141.35, lat: 43.06, display_name: "Sapporo Station, Japan" }])[0]
    const job = buildPlaceResolutionJobs([broadPlace], new Map([[broadPlace.id, [141.35, 43.06]]]))[0]
    expect(placeResolutionMatch(broadPlace, longerName)).toBe("possible")
    expect(automaticPlaceResolutionCandidate(job, [longerName])).toBeNull()
  })

  it("auto-populates only one exact candidate near a known itinerary anchor", () => {
    const job = buildPlaceResolutionJobs([place()], new Map([["place-a", [141.35, 43.06]]]))[0]
    const candidate = parsePlaceResolutionCandidates([{ osm_type: "node", osm_id: 5, lon: 141.351, lat: 43.061, display_name: "例駅, Example city" }])[0]
    expect(automaticPlaceResolutionCandidate(job, [candidate])).toEqual(candidate)
    expect(automaticPlaceResolutionCandidate({ ...job, geographicBias: null }, [candidate])).toBeNull()
    expect(automaticPlaceResolutionCandidate(job, [candidate, { ...candidate, osmId: 6 }])).toBeNull()
    expect(automaticPlaceResolutionCandidate(job, [{ ...candidate, coordinate: [141.5, 43.06] }])).toBeNull()
  })

  it("uses geographic context to discard exact-name duplicates outside the itinerary area", () => {
    const job = buildPlaceResolutionJobs([place()], new Map([["place-a", [141.35, 43.06]]]))[0]
    const nearby = parsePlaceResolutionCandidates([{ osm_type: "node", osm_id: 5, lon: 141.351, lat: 43.061, display_name: "例駅, Example city" }])[0]
    const distant = { ...nearby, osmId: 6, coordinate: [140.9, 43.1] as [number, number] }
    const nearbyDuplicate = { ...nearby, osmId: 7, coordinate: [141.352, 43.061] as [number, number] }
    expect(automaticPlaceResolutionCandidate(job, [nearby, distant])).toEqual(nearby)
    expect(automaticPlaceResolutionCandidate(job, [nearby, nearbyDuplicate])).toBeNull()
  })

  it("caches provider results locally under an opaque key and expires them", () => {
    const values = new Map<string, string>()
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value) },
    }
    const candidate = parsePlaceResolutionCandidates([{ osm_type: "node", osm_id: 5, lon: 141.35, lat: 43.06, display_name: "Example" }])[0]
    const bias: [number, number] = [141.35, 43.06]
    writePlaceResolutionCache(storage, "https://geo.example/nominatim", "Example", "en", [candidate], bias, 1000)
    expect(values.keys().next().value).toMatch(/^fieldtrip\.place-resolution-cache\.v1:[a-f0-9]{64}$/)
    expect(readPlaceResolutionCache(storage, "https://geo.example/nominatim", "Example", "en", bias, 2000)?.candidates).toEqual([candidate])
    expect(readPlaceResolutionCache(storage, "https://geo.example/nominatim", "Example", "en", bias, 1000 + 31 * 24 * 60 * 60 * 1000)).toBeNull()
    expect(placeResolutionCacheKey("https://geo.example/nominatim", "Example", "en", bias)).toBe([...values.keys()][0])
    expect(placeResolutionCacheKey("https://geo.example/nominatim", "Example", "en", [140.9, 43.1])).not.toBe([...values.keys()][0])
  })
})
