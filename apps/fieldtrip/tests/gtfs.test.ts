import { zipSync, strToU8 } from "fflate"
import { describe, expect, it } from "vitest"
import { findGtfsRouteCandidates, parseGtfsScheduleZip } from "../src/domain/gtfs"

const feedFile = (contents: Record<string, string>) => new Uint8Array(zipSync(Object.fromEntries(Object.entries(contents).map(([name, text]) => [name, strToU8(text)]))))

function sampleFeed(routeType = "2", frequencyBased = false, nested = false, includeShape = true, originCoordinates: [string, string] = ["35.6001", "139.7001"], missingMiddleCoordinate = false) {
  const contents: Record<string, string> = {
    "agency.txt": "agency_id,agency_name,agency_url,agency_timezone\na1,Test Rail,https://rail.example,Asia/Tokyo\n",
    "stops.txt": [
      "stop_id,stop_name,stop_lat,stop_lon,platform_code",
      `origin,"West Station",${originCoordinates[0]},${originCoordinates[1]},2`,
      missingMiddleCoordinate ? 'middle,"River Station",,,1' : 'middle,"River Station",35.6060,139.7120,1',
      'destination,"Harbor Terminal",35.6972,139.8440,3',
    ].join("\n"),
    "routes.txt": `route_id,route_short_name,route_long_name,route_type\nr1,快速,City-Harbor Line,${routeType}\n`,
    "translations.txt": [
      "table_name,field_name,language,translation,record_id",
      "routes,route_long_name,en,City Harbor Line,r1",
      "routes,route_long_name,ko,시티 하버선,r1",
      "trips,trip_headsign,en,Harbor Terminal,t1",
      "trips,trip_headsign,ko,항구 터미널,t1",
      "stops,stop_name,en,West Station,origin",
      "stops,stop_name,ko,웨스트 역,origin",
      "stops,stop_name,ja,西駅,origin",
      "stops,stop_name,en,River Station,middle",
      "stops,stop_name,ko,리버 역,middle",
      "stops,stop_name,en,Harbor Terminal,destination",
      "stops,stop_name,ko,항구 터미널,destination",
    ].join("\n"),
    "trips.txt": "route_id,service_id,trip_id,trip_headsign,direction_id,shape_id\nr1,weekday,t1,Harbor,0,s1\nr1,weekday,t2,Harbor,0,s1\n",
    "stop_times.txt": [
      "trip_id,arrival_time,departure_time,stop_id,stop_sequence",
      "t1,09:10:00,09:10:00,origin,1",
      "t1,09:20:00,09:21:00,middle,2",
      "t1,09:45:00,09:45:00,destination,3",
      "t2,24:10:00,24:10:00,origin,1",
      "t2,24:20:00,24:21:00,middle,2",
      "t2,24:45:00,24:45:00,destination,3",
    ].join("\n"),
    "shapes.txt": [
      "shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence",
      "s1,35.6001,139.7001,1",
      "s1,35.6060,139.7120,2",
      "s1,35.6972,139.8440,3",
    ].join("\n"),
    "calendar.txt": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nweekday,1,1,1,1,1,0,0,20300101,20301231\n",
    "calendar_dates.txt": "service_id,date,exception_type\nweekday,20300315,2\nweekday,20300317,1\n",
    "feed_info.txt": "feed_publisher_name,feed_publisher_url,feed_lang,feed_start_date,feed_end_date,feed_version\n\"Example Transit Test Feed\",https://data.example,en,20300101,20300430,4.0\n",
    "licenses.txt": "license_id,license_url\nCC BY 4.0,https://creativecommons.org/licenses/by/4.0/\n",
  }
  if (frequencyBased) contents["frequencies.txt"] = "trip_id,start_time,end_time,headway_secs\nt2,24:10:00,25:00:00,600\n"
  if (!includeShape) {
    delete contents["shapes.txt"]
    contents["trips.txt"] = "route_id,service_id,trip_id,trip_headsign,direction_id\nr1,weekday,t1,Harbor,0\nr1,weekday,t2,Harbor,0\n"
  }
  return feedFile(nested ? Object.fromEntries(Object.entries(contents).map(([name, text]) => [`gtfs/${name}`, text])) : contents)
}

describe("local GTFS schedule and geometry references", () => {
  it("parses a UTF-8 feed and quoted comma fields without sending network requests", () => {
    const feed = parseGtfsScheduleZip(sampleFeed())
    expect(feed.summary).toMatchObject({
      publisherName: "Example Transit Test Feed",
      publisherUrl: "https://data.example",
      language: "en",
      startDate: "2030-01-01",
      endDate: "2030-04-30",
      version: "4.0",
      licenseNames: ["CC BY 4.0"],
      licenseUrls: ["https://creativecommons.org/licenses/by/4.0/"],
      stopCount: 3,
      routeCount: 1,
      tripCount: 2,
      shapeCount: 1,
    })
  })

  it("slices the sourced shape between the ordered matched stops and returns a dated static schedule", () => {
    const feed = parseGtfsScheduleZip(sampleFeed())
    const candidates = findGtfsRouteCandidates(feed, {
      mode: "rail",
      from: [139.7001, 35.6001],
      to: [139.844, 35.6972],
      date: "2030-03-14",
      targetTime: "09:08",
    })
    expect(candidates).toHaveLength(2)
    expect(candidates[0]).toMatchObject({
      routeName: "快速",
      routeLocalName: "City Harbor Line",
      routeKoreanName: "시티 하버선",
      headsign: "Harbor",
      headsignLocalName: "Harbor Terminal",
      headsignKoreanName: "항구 터미널",
      originName: "West Station",
      originLocalName: "West Station",
      originKoreanName: "웨스트 역",
      originPlatform: "2",
      destinationName: "Harbor Terminal",
      destinationLocalName: "Harbor Terminal",
      destinationKoreanName: "항구 터미널",
      destinationPlatform: "3",
      departure: "09:10",
      arrival: "09:45",
      durationMinutes: 35,
      serviceState: "active",
      feedCoverage: "covered",
      geometry: [[139.7001, 35.6001], [139.712, 35.606], [139.844, 35.6972]],
      transitStops: [
        { id: "origin", sequence: 1, name: "West Station", localName: "West Station", koreanName: "웨스트 역", coordinate: [139.7001, 35.6001] },
        { id: "middle", sequence: 2, name: "River Station", localName: "River Station", koreanName: "리버 역", coordinate: [139.712, 35.606] },
        { id: "destination", sequence: 3, name: "Harbor Terminal", localName: "Harbor Terminal", koreanName: "항구 터미널", coordinate: [139.844, 35.6972] },
      ],
    })
    expect(candidates[1]).toMatchObject({ departure: "00:10 (+1d)", arrival: "00:45 (+1d)", durationMinutes: 35 })
  })

  it("keeps ordered timetable matches from feeds that do not provide shapes without inventing geometry", () => {
    const feed = parseGtfsScheduleZip(sampleFeed("3", false, false, false))
    expect(feed.summary.shapeCount).toBe(0)
    const candidates = findGtfsRouteCandidates(feed, {
      mode: "bus",
      from: [139.7001, 35.6001],
      to: [139.844, 35.6972],
      date: "2030-03-14",
      targetTime: "09:08",
    })
    expect(candidates[0]).toMatchObject({
      routeName: "快速",
      originName: "West Station",
      destinationName: "Harbor Terminal",
      departure: "09:10",
      arrival: "09:45",
      durationMinutes: 35,
      serviceState: "active",
      feedCoverage: "covered",
      geometry: null,
      distanceKm: null,
      transitStops: [
        { id: "origin", sequence: 1, name: "West Station", localName: "West Station", koreanName: "웨스트 역", coordinate: [139.7001, 35.6001] },
        { id: "middle", sequence: 2, name: "River Station", localName: "River Station", koreanName: "리버 역", coordinate: [139.712, 35.606] },
        { id: "destination", sequence: 3, name: "Harbor Terminal", localName: "Harbor Terminal", koreanName: "항구 터미널", coordinate: [139.844, 35.6972] },
      ],
    })
  })

  it("retains an unlocated intermediate stop in the journey sequence and leaves its map point unknown", () => {
    const feed = parseGtfsScheduleZip(sampleFeed("3", false, false, false, ["35.6001", "139.7001"], true))
    const candidates = findGtfsRouteCandidates(feed, {
      mode: "bus",
      from: [139.7001, 35.6001],
      to: [139.844, 35.6972],
      date: "2030-03-14",
      targetTime: "09:08",
    })
    expect(candidates[0].transitStops).toEqual([
      expect.objectContaining({ id: "origin", sequence: 1, platform: "2", coordinate: [139.7001, 35.6001] }),
      expect.objectContaining({ id: "middle", sequence: 2, name: "River Station", platform: "1", coordinate: null }),
      expect.objectContaining({ id: "destination", sequence: 3, coordinate: [139.844, 35.6972] }),
    ])
  })

  it("uses explicit multilingual boarding and exit names before surrounding place coordinates", () => {
    const feed = parseGtfsScheduleZip(sampleFeed())
    const candidates = findGtfsRouteCandidates(feed, {
      mode: "rail",
      // These coordinates are intentionally near a different feed stop. The
      // explicit itinerary stops are stronger evidence and must win.
      from: [139.712, 35.606],
      to: [139.7001, 35.6001],
      fromStopName: "西駅 · 2番線",
      toStopName: "항구 터미널 · platform 3",
      date: "2030-03-14",
    })

    expect(candidates).toHaveLength(2)
    expect(candidates[0]).toMatchObject({
      originName: "West Station",
      destinationName: "Harbor Terminal",
      originMatch: "name",
      destinationMatch: "name",
      originDistanceMeters: expect.any(Number),
      destinationDistanceMeters: expect.any(Number),
      geometry: [[139.7001, 35.6001], [139.712, 35.606], [139.844, 35.6972]],
    })
  })

  it("extracts a stop identity from qualified bay guidance without taking the route description as the stop name", () => {
    const feed = parseGtfsScheduleZip(sampleFeed())
    const candidates = findGtfsRouteCandidates(feed, {
      mode: "rail",
      from: [139.7, 35.6],
      to: [139.844, 35.6972],
      fromStopName: "West Station bus terminal, stand 3 · routes 10/11 toward Harbor Terminal",
      toStopName: "Harbor Terminal · exact curb position not confirmed",
      date: "2030-03-14",
    })

    expect(candidates[0]).toMatchObject({
      originName: "West Station",
      destinationName: "Harbor Terminal",
      originMatch: "name",
      destinationMatch: "name",
    })
  })

  it("allows explicit stop-name matching without coordinates and keeps genuinely unknown endpoint measures unknown", () => {
    const feed = parseGtfsScheduleZip(sampleFeed("2", false, false, false))
    const candidates = findGtfsRouteCandidates(feed, {
      mode: "rail",
      from: null,
      to: null,
      fromStopName: "웨스트 역 · platform 2",
      toStopName: "Harbor Terminal",
      date: "2030-03-14",
    })

    expect(candidates).toHaveLength(2)
    expect(candidates[0]).toMatchObject({
      originMatch: "name",
      destinationMatch: "name",
      originDistanceMeters: null,
      destinationDistanceMeters: null,
      geometry: null,
      transitStops: expect.arrayContaining([
        expect.objectContaining({ name: "West Station", coordinate: [139.7001, 35.6001] }),
        expect.objectContaining({ name: "Harbor Terminal", coordinate: [139.844, 35.6972] }),
      ]),
    })
  })

  it("never silently falls back to a coordinate-near stop when an explicit boarding name misses", () => {
    const feed = parseGtfsScheduleZip(sampleFeed())
    expect(findGtfsRouteCandidates(feed, {
      mode: "rail",
      from: [139.7001, 35.6001],
      to: [139.844, 35.6972],
      fromStopName: "A different station",
      toStopName: "Harbor Terminal",
      date: "2030-03-14",
    })).toEqual([])
  })

  it("uses coordinates when a boarding field contains only a platform descriptor or an unknown placeholder", () => {
    const feed = parseGtfsScheduleZip(sampleFeed())
    for (const fromStopName of ["Platform 2", "Unknown"]) {
      const candidates = findGtfsRouteCandidates(feed, {
        mode: "rail",
        from: [139.7001, 35.6001],
        to: [139.844, 35.6972],
        fromStopName,
        toStopName: "Exit 3",
        date: "2030-03-14",
      })

      expect(candidates).toHaveLength(2)
      expect(candidates[0]).toMatchObject({ originName: "West Station", destinationName: "Harbor Terminal", originMatch: "coordinate", destinationMatch: "coordinate" })
    }
  })

  it("honors service exceptions, feed validity, and travel direction", () => {
    const feed = parseGtfsScheduleZip(sampleFeed())
    const input = { mode: "rail" as const, from: [139.7001, 35.6001] as [number, number], to: [139.844, 35.6972] as [number, number] }
    expect(findGtfsRouteCandidates(feed, { ...input, date: "2030-03-15" })[0]?.serviceState).toBe("inactive")
    expect(findGtfsRouteCandidates(feed, { ...input, date: "2030-03-17" })[0]?.serviceState).toBe("active")
    expect(findGtfsRouteCandidates(feed, { ...input, date: "2030-05-01" })[0]?.feedCoverage).toBe("outside")
    expect(findGtfsRouteCandidates(feed, { ...input, from: input.to, to: input.from, date: "2030-03-14" })).toEqual([])
  })

  it("keeps frequency-based trips from implying fixed departures, and accepts one safe zip root", () => {
    const feed = parseGtfsScheduleZip(sampleFeed("2", true, true))
    const candidates = findGtfsRouteCandidates(feed, {
      mode: "rail",
      from: [139.7001, 35.6001],
      to: [139.844, 35.6972],
      date: "2030-03-14",
    })
    expect(candidates).toHaveLength(2)
    expect(candidates[1]).toMatchObject({
      frequencyBased: true,
      departure: null,
      arrival: null,
      durationMinutes: null,
      serviceState: "active",
      feedCoverage: "covered",
    })
  })

  it("maps only explicitly supported GTFS modes and rejects unsupported mode guesses", () => {
    const cases = [
      ["0", "rail"], ["1", "metro"], ["2", "rail"], ["3", "bus"], ["4", "ferry"],
      ["5", "rail"], ["6", "ropeway"], ["7", "ropeway"], ["11", "bus"], ["12", "rail"],
    ] as const
    for (const [routeType, mode] of cases) {
      const feed = parseGtfsScheduleZip(sampleFeed(routeType))
      const candidates = findGtfsRouteCandidates(feed, {
        mode,
        from: [139.7001, 35.6001],
        to: [139.844, 35.6972],
        date: "2030-03-14",
      })
      expect(candidates.length, `route_type ${routeType}`).toBe(2)
      expect(candidates[0].routeMode).toBe(mode)
    }

    for (const routeType of ["8", "9", "10", "100", "500", "600", "800", "900", "not-a-number"]) {
      const feed = parseGtfsScheduleZip(sampleFeed(routeType))
      expect(findGtfsRouteCandidates(feed, {
        mode: "rail",
        from: [139.7001, 35.6001],
        to: [139.844, 35.6972],
        date: "2030-03-14",
      }), `route_type ${routeType}`).toEqual([])
    }
  })

  it("rejects unsupported or malformed feeds and never fabricates an unmatched path", () => {
    expect(() => parseGtfsScheduleZip(strToU8("not a zip"))).toThrow("not a readable GTFS ZIP")
    const feed = parseGtfsScheduleZip(sampleFeed())
    expect(findGtfsRouteCandidates(feed, { mode: "bus", from: [139.7001, 35.6001], to: [139.844, 35.6972], date: "2030-03-14" })).toEqual([])
    expect(findGtfsRouteCandidates(feed, { mode: "rail", from: [139, 35], to: [140, 36], date: "2030-03-14" })).toEqual([])
  })

  it("rejects empty, whitespace, and malformed stop coordinates instead of coercing them to zero", () => {
    for (const originCoordinates of [["", "139.7"], [" ", "139.7"], ["north", "139.7"], ["0x10", "139.7"]] as [string, string][]) {
      const feed = parseGtfsScheduleZip(sampleFeed("2", false, false, true, originCoordinates))
      expect(feed.patterns.flatMap((pattern) => pattern.stops.map((stop) => stop.stop.coordinate))).not.toContainEqual([0, 0])
      expect(feed.patterns.flatMap((pattern) => pattern.stops).find((stop) => stop.stop.id === "origin")?.stop.coordinate ?? null).toBeNull()
    }
  })
})
