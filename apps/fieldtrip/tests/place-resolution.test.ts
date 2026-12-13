import { describe, expect, it, vi } from "vitest"
import type { Place } from "../src/domain/model"
import { applyPlaceCoordinateCandidate, automaticPlaceResolutionCandidate, automaticReferencePlaceResolutionCandidate, buildPlaceResolutionJobs, buildPlaceResolutionReferenceIndex, findPlaceResolutionCandidates, isPlaceResolutionJobCurrent, isUnselectedLodgingPlace, parsePlaceResolutionCandidates, placeResolutionBiasRevision, placeResolutionCacheKey, placeResolutionCandidateIdentity, placeResolutionContextDistanceMeters, placeResolutionMatch, placeResolutionRevision, placeResolverSearchUrl, readPlaceResolutionCache, sortPlaceResolutionCandidates, writePlaceResolutionCache } from "../src/domain/place-resolution"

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

  it("identifies an unselected lodging placeholder in either imported status field", () => {
    expect(isUnselectedLodgingPlace(place({ legacySource: { coordinateStatus: "hotel_unselected" } }))).toBe(true)
    expect(isUnselectedLodgingPlace(place({ legacySource: { source: { coordinate_status: "hotel_unselected" } } }))).toBe(true)
    expect(isUnselectedLodgingPlace(place({ legacySource: { coordinateStatus: "unresolved" } }))).toBe(false)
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

  it("keeps Japanese partial names in the review queue without auto-selecting them", () => {
    const target = place({ id: "branch-place", name: "青空屋神社前店", localName: "Aozora shrine-front branch" })
    const feature = {
      type: "Feature",
      geometry: { type: "Point", coordinates: [141.31, 43.05] },
      properties: { "@osm_type": "node", "@id": 987, name: "青空屋", shop: "confectionery" },
    }
    const candidate = buildPlaceResolutionReferenceIndex([
      { file: "local-places.geojson", sha256: "b".repeat(64), payload: { type: "FeatureCollection", features: [feature] } },
    ], [target]).get(target.id)?.[0]
    const job = buildPlaceResolutionJobs([target], new Map([[target.id, [141.31, 43.05]]]))[0]

    expect(candidate).toMatchObject({ displayName: "青空屋", referenceGeometryType: "Point" })
    expect(placeResolutionMatch(job.place, candidate!)).toBe("possible")
    expect(automaticReferencePlaceResolutionCandidate(job, [candidate!])).toBeNull()

    const genericCity = { ...candidate!, displayName: "札幌" }
    expect(placeResolutionMatch(place({ name: "アカプラ", localName: "Akapura" }), genericCity)).toBe("weak")
  })

  it("orders same-confidence candidates by nearby mapped trip context", () => {
    const target = place({ id: "context-place", name: "栄町駅", localName: "사카에마치역" })
    const job = buildPlaceResolutionJobs([target], new Map([[target.id, [141.367, 43.113]]]))[0]
    const far = { sourceKind: "openstreetmap" as const, osmType: "node" as const, osmId: 100, coordinate: [141.36, 43.11] as [number, number], displayName: "地下鉄栄町駅", category: "public_transport", type: "platform", sourceUrl: "https://www.openstreetmap.org/node/100" }
    const near = { ...far, osmId: 101, coordinate: [141.3671, 43.1131] as [number, number], sourceUrl: "https://www.openstreetmap.org/node/101" }

    expect(placeResolutionMatch(job.place, far)).toBe("possible")
    expect(placeResolutionContextDistanceMeters(job.geographicBias, near)).toBeLessThan(placeResolutionContextDistanceMeters(job.geographicBias, far)!)
    expect(sortPlaceResolutionCandidates(job, [far, near])).toEqual([near, far])
    expect(automaticReferencePlaceResolutionCandidate(job, [near, far])).toBeNull()
  })

  it("auto-populates only one exact candidate near a known itinerary anchor", () => {
    const job = buildPlaceResolutionJobs([place()], new Map([["place-a", [141.35, 43.06]]]))[0]
    const candidate = parsePlaceResolutionCandidates([{ osm_type: "node", osm_id: 5, lon: 141.351, lat: 43.061, display_name: "例駅, Example city" }])[0]
    expect(automaticPlaceResolutionCandidate(job, [candidate])).toEqual(candidate)
    expect(automaticPlaceResolutionCandidate({ ...job, geographicBias: null }, [candidate])).toBeNull()
    expect(automaticPlaceResolutionCandidate(job, [candidate, { ...candidate, osmId: 6 }])).toBeNull()
    expect(automaticPlaceResolutionCandidate(job, [{ ...candidate, coordinate: [141.5, 43.06] }])).toBeNull()
  })

  it("indexes attached GeoJSON point references without treating map links as coordinate provenance", () => {
    const geojson = {
      type: "FeatureCollection",
      features: [
        { type: "Feature", id: "one", geometry: { type: "Point", coordinates: [141.35, 43.06] }, properties: { name_ja: "例駅", address_ja_jp: "1 Example Street", source: "https://official.example/station", source_note: "Official station point; venue entrance is unconfirmed.", map: "https://www.google.com/maps/search/?api=1" } },
        { type: "Feature", id: "two", geometry: { type: "Point", coordinates: [141.36, 43.07] }, properties: { name: "Example station", source: "https://official.example/other" } },
        { type: "Feature", id: "similar", geometry: { type: "Point", coordinates: [141.37, 43.08] }, properties: { name: "Example station west", source: "https://official.example/west" } },
        { type: "Feature", id: "bad", geometry: { type: "Point", coordinates: [null, 43.07] }, properties: { name: "Example station" } },
      ],
    }
    const index = buildPlaceResolutionReferenceIndex([{ file: "points.geojson", sha256: "a".repeat(64), payload: geojson }], [place()])
    const candidates = index.get("place-a") ?? []
    expect(candidates).toHaveLength(3)
    expect(candidates.map(placeResolutionCandidateIdentity)).toEqual([
      `reference:${"a".repeat(64)}:points.geojson:one`,
      `reference:${"a".repeat(64)}:points.geojson:two`,
      `reference:${"a".repeat(64)}:points.geojson:similar`,
    ])
    expect(candidates.every((candidate) => candidate.sourceKind === "local_reference" && candidate.sourceUrl?.startsWith("https://official.example/"))).toBe(true)
    expect(candidates[0].address).toBe("1 Example Street")
    expect(candidates[0].sourceNote).toBe("Official station point; venue entrance is unconfirmed.")
    expect(candidates.some((candidate) => candidate.sourceUrl?.includes("google.com"))).toBe(false)
    const job = buildPlaceResolutionJobs([place()])[0]
    expect(automaticReferencePlaceResolutionCandidate(job, candidates)).toBeNull()
    expect(automaticReferencePlaceResolutionCandidate(job, candidates.slice(0, 1))).toEqual(candidates[0])
    const saved = applyPlaceCoordinateCandidate(place({ address: null }), candidates[0], "2026-12-06T12:00:00.000Z")
    expect(saved).toMatchObject({ coordinate: [141.35, 43.06], coordinateKind: "representative_point", address: "1 Example Street" })
    expect(saved.evidence[0]).toMatchObject({ status: "unverified", sourceUrl: "https://official.example/station" })
    expect(saved.evidence[0].note).toContain("Source note (unverified): Official station point; venue entrance is unconfirmed.")
    expect(saved.evidence[1]).toMatchObject({ field: "address", status: "unverified", sourceUrl: "https://official.example/station" })
    expect(saved.evidence[0].note).toContain(`SHA-256 ${"a".repeat(64)}`)
  })

  it("deduplicates the same sourced OSM feature across local files while retaining coordinate conflicts", () => {
    const feature = (longitude: number) => ({
      type: "Feature",
      id: "n123",
      geometry: { type: "Point", coordinates: [longitude, 43.06] },
      properties: { name: "Example station", "name:en": "Example station" },
    })
    const sources = [
      { file: "osm-places.geojson", sha256: "c".repeat(64), payload: { type: "FeatureCollection", features: [feature(141.35)] } },
      { file: "osm-entrances.geojson", sha256: "d".repeat(64), payload: { type: "FeatureCollection", features: [feature(141.35)] } },
    ]
    const job = buildPlaceResolutionJobs([place()])[0]
    const candidates = buildPlaceResolutionReferenceIndex(sources, [place()]).get("place-a") ?? []
    expect(candidates).toHaveLength(1)
    expect(candidates[0].sourceUrl).toBe("https://www.openstreetmap.org/node/123")
    expect(automaticReferencePlaceResolutionCandidate(job, candidates)).toEqual(candidates[0])

    const conflicting = buildPlaceResolutionReferenceIndex([
      ...sources,
      { file: "osm-updated.geojson", sha256: "e".repeat(64), payload: { type: "FeatureCollection", features: [feature(141.36)] } },
    ], [place()]).get("place-a") ?? []
    expect(conflicting).toHaveLength(2)
    expect(automaticReferencePlaceResolutionCandidate(job, conflicting)).toBeNull()
  })

  it("matches colon-delimited multilingual OSM names and derives element provenance from GeoJSON properties", () => {
    const target = place({ name: "Sapporo Station", localName: "札幌駅" })
    const feature = {
      type: "Feature",
      geometry: { type: "Point", coordinates: [141.3508, 43.0687] },
      properties: { "@osm_type": "node", "@id": 987654, "name:ja": "札幌駅", "name:en": "Sapporo Station", railway: "station" },
    }
    const candidates = buildPlaceResolutionReferenceIndex([
      { file: "hokkaido-exact-name-features.geojson", sha256: "f".repeat(64), payload: { type: "FeatureCollection", features: [feature] } },
    ], [target]).get(target.id) ?? []
    expect(candidates).toHaveLength(1)
    expect(candidates[0]).toMatchObject({
      displayName: "札幌駅",
      matchedNames: ["札幌駅", "Sapporo Station"],
      category: "railway=station",
      type: "node",
      sourceUrl: "https://www.openstreetmap.org/node/987654",
      referenceFeatureId: "node/987654",
    })
    expect(candidates[0].sourceNote).toContain("© OpenStreetMap contributors · ODbL-1.0")
    const job = buildPlaceResolutionJobs([target])[0]
    expect(automaticReferencePlaceResolutionCandidate(job, candidates)).toEqual(candidates[0])
    const saved = applyPlaceCoordinateCandidate(target, candidates[0], "2026-12-12T12:00:00.000Z")
    expect(saved).toMatchObject({ coordinate: [141.3508, 43.0687], coordinateKind: "representative_point" })
    expect(saved.evidence[0].note).toContain("ODbL-1.0")
    expect(saved.evidence[0].status).toBe("unverified")
  })

  it("uses source-derived representative points for named lines and areas", () => {
    const linePlace = place({ id: "line-place", name: "Riverside Path", localName: null })
    const areaPlace = place({ id: "area-place", name: "Central Plaza", localName: null })
    const candidates = buildPlaceResolutionReferenceIndex([
      {
        file: "named-geometries.geojson",
        sha256: "e".repeat(64),
        payload: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              geometry: { type: "LineString", coordinates: [[0, 0], [0.01, 0], [0.02, 0]] },
              properties: { "@osm_type": "way", "@id": 123, name: "Riverside Path", highway: "footway" },
            },
            {
              type: "Feature",
              geometry: { type: "Polygon", coordinates: [[[10, 10], [12, 10], [12, 12], [10, 12], [10, 10]]] },
              properties: { "@osm_type": "relation", "@id": 456, name: "Central Plaza", leisure: "park" },
            },
            {
              type: "Feature",
              geometry: { type: "LineString", coordinates: [[181, 0], [182, 1]] },
              properties: { "@osm_type": "way", "@id": 789, name: "Riverside Path" },
            },
          ],
        },
      },
    ], [linePlace, areaPlace])

    const line = candidates.get(linePlace.id)?.[0]
    const area = candidates.get(areaPlace.id)?.[0]
    expect(line).toMatchObject({
      coordinate: [0.01, 0],
      type: "way",
      sourceUrl: "https://www.openstreetmap.org/way/123",
    })
    expect(line?.sourceNote).toContain("representative point from feature geometry")
    expect(area).toMatchObject({
      coordinate: [11, 11],
      type: "relation",
      sourceUrl: "https://www.openstreetmap.org/relation/456",
    })
  })

  it("keeps a unique exact-name OSM point selectable beside area representations", () => {
    const target = place({ id: "station", name: "Central Station", localName: null })
    const features = [
      { type: "Feature", geometry: { type: "Point", coordinates: [10, 10] }, properties: { "@osm_type": "node", "@id": 101, name: "Central Station" } },
      { type: "Feature", geometry: { type: "Polygon", coordinates: [[[9.99, 9.99], [10.01, 9.99], [10.01, 10.01], [9.99, 10.01], [9.99, 9.99]]] }, properties: { "@osm_type": "way", "@id": 102, name: "Central Station", railway: "station" } },
    ]
    const candidates = buildPlaceResolutionReferenceIndex([
      { file: "station-features.geojson", sha256: "d".repeat(64), payload: { type: "FeatureCollection", features } },
    ], [target]).get(target.id) ?? []
    const job = buildPlaceResolutionJobs([target])[0]

    expect(candidates).toHaveLength(2)
    expect(automaticReferencePlaceResolutionCandidate(job, candidates)).toMatchObject({
      coordinate: [10, 10],
      referenceGeometryType: "Point",
    })
    expect(automaticReferencePlaceResolutionCandidate(job, [
      ...candidates,
      { ...candidates[0], coordinate: [10.1, 10.1], referenceFeatureId: "node/103" },
    ])).toBeNull()
  })

  it("keeps local source candidates reviewable when they lack a source URL or share a place group", () => {
    const geojson = { type: "FeatureCollection", features: [{ type: "Feature", geometry: { type: "Point", coordinates: [141.35, 43.06] }, properties: { name: "Example station" } }] }
    const candidate = buildPlaceResolutionReferenceIndex([{ file: "points.geojson", sha256: "b".repeat(64), payload: geojson }], [place()]).get("place-a")?.[0]
    expect(candidate).toBeDefined()
    if (!candidate) return
    const job = buildPlaceResolutionJobs([place()])[0]
    expect(automaticReferencePlaceResolutionCandidate(job, [candidate])).toBeNull()
    expect(automaticReferencePlaceResolutionCandidate({ ...job, placeIds: ["place-a", "place-b"] }, [{ ...candidate, sourceUrl: "https://official.example/place" }])).toBeNull()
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
