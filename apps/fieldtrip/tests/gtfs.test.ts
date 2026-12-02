import { zipSync, strToU8 } from "fflate"
import { describe, expect, it } from "vitest"
import { findGtfsRouteCandidates, parseGtfsScheduleZip } from "../src/domain/gtfs"

const feedFile = (contents: Record<string, string>) => new Uint8Array(zipSync(Object.fromEntries(Object.entries(contents).map(([name, text]) => [name, strToU8(text)]))))

function sampleFeed(routeType = "2", frequencyBased = false, nested = false, includeShape = true) {
  const contents: Record<string, string> = {
    "agency.txt": "agency_id,agency_name,agency_url,agency_timezone\na1,Regional Transit Example,https://transit.example,America/Los_Angeles\n",
    "stops.txt": [
      "stop_id,stop_name,stop_lat,stop_lon,platform_code",
      'origin,"North Harbor, West",47.6062,-122.3321,2',
      'middle,"Cedar Park Station",47.6160,-122.3221,1',
      'destination,"Riverside Market",47.6350,-122.3000,3',
    ].join("\n"),
    "routes.txt": `route_id,route_short_name,route_long_name,route_type\nr1,Rapid,Harbor Connector,${routeType}\n`,
    "trips.txt": "route_id,service_id,trip_id,trip_headsign,direction_id,shape_id\nr1,weekday,t1,Riverside Market,0,s1\nr1,weekday,t2,Riverside Market,0,s1\n",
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
      "s1,47.6062,-122.3321,1",
      "s1,47.6160,-122.3221,2",
      "s1,47.6350,-122.3000,3",
    ].join("\n"),
    "calendar.txt": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nweekday,1,1,1,1,1,0,0,20310101,20311231\n",
    "calendar_dates.txt": "service_id,date,exception_type\nweekday,20310610,2\nweekday,20310614,1\n",
    "feed_info.txt": "feed_publisher_name,feed_publisher_url,feed_lang,feed_start_date,feed_end_date,feed_version\nRegional Test Feed,https://data.example,en,20310101,20311231,4.0\n",
    "licenses.txt": "license_id,license_url\nCC BY 4.0,https://creativecommons.org/licenses/by/4.0/\n",
  }
  if (frequencyBased) contents["frequencies.txt"] = "trip_id,start_time,end_time,headway_secs\nt2,24:10:00,25:00:00,600\n"
  if (!includeShape) {
    delete contents["shapes.txt"]
    contents["trips.txt"] = "route_id,service_id,trip_id,trip_headsign,direction_id\nr1,weekday,t1,Riverside Market,0\nr1,weekday,t2,Riverside Market,0\n"
  }
  return feedFile(nested ? Object.fromEntries(Object.entries(contents).map(([name, text]) => [`gtfs/${name}`, text])) : contents)
}

describe("local GTFS schedule and geometry references", () => {
  it("parses a UTF-8 feed and quoted comma fields without sending network requests", () => {
    const feed = parseGtfsScheduleZip(sampleFeed())
    expect(feed.summary).toMatchObject({
      publisherName: "Regional Test Feed",
      publisherUrl: "https://data.example",
      language: "en",
      startDate: "2031-01-01",
      endDate: "2031-12-31",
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
      from: [-122.3321, 47.6062],
      to: [-122.3, 47.635],
      date: "2031-06-09",
      targetTime: "09:08",
    })
    expect(candidates).toHaveLength(2)
    expect(candidates[0]).toMatchObject({
      routeName: "Rapid",
      headsign: "Riverside Market",
      originName: "North Harbor, West",
      originPlatform: "2",
      destinationName: "Riverside Market",
      destinationPlatform: "3",
      departure: "09:10",
      arrival: "09:45",
      durationMinutes: 35,
      serviceState: "active",
      feedCoverage: "covered",
      geometry: [[-122.3321, 47.6062], [-122.3221, 47.616], [-122.3, 47.635]],
    })
    expect(candidates[1]).toMatchObject({ departure: "00:10 (+1d)", arrival: "00:45 (+1d)", durationMinutes: 35 })
  })

  it("keeps ordered timetable matches from feeds that do not provide shapes without inventing geometry", () => {
    const feed = parseGtfsScheduleZip(sampleFeed("2", false, false, false))
    expect(feed.summary.shapeCount).toBe(0)
    const candidates = findGtfsRouteCandidates(feed, {
      mode: "rail",
      from: [-122.3321, 47.6062],
      to: [-122.3, 47.635],
      date: "2031-06-09",
      targetTime: "09:08",
    })
    expect(candidates[0]).toMatchObject({
      routeName: "Rapid",
      originName: "North Harbor, West",
      destinationName: "Riverside Market",
      departure: "09:10",
      arrival: "09:45",
      durationMinutes: 35,
      serviceState: "active",
      feedCoverage: "covered",
      geometry: null,
      distanceKm: null,
    })
  })

  it("honors service exceptions, feed validity, and travel direction", () => {
    const feed = parseGtfsScheduleZip(sampleFeed())
    const input = { mode: "rail" as const, from: [-122.3321, 47.6062] as [number, number], to: [-122.3, 47.635] as [number, number] }
    expect(findGtfsRouteCandidates(feed, { ...input, date: "2031-06-10" })[0]?.serviceState).toBe("inactive")
    expect(findGtfsRouteCandidates(feed, { ...input, date: "2031-06-14" })[0]?.serviceState).toBe("active")
    expect(findGtfsRouteCandidates(feed, { ...input, date: "2032-01-01" })[0]?.feedCoverage).toBe("outside")
    expect(findGtfsRouteCandidates(feed, { ...input, from: input.to, to: input.from, date: "2031-06-09" })).toEqual([])
  })

  it("keeps frequency-based trips from implying fixed departures, and accepts one safe zip root", () => {
    const feed = parseGtfsScheduleZip(sampleFeed("2", true, true))
    const candidates = findGtfsRouteCandidates(feed, {
      mode: "rail",
      from: [-122.3321, 47.6062],
      to: [-122.3, 47.635],
      date: "2031-06-09",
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
        from: [-122.3321, 47.6062],
        to: [-122.3, 47.635],
        date: "2031-06-09",
      })
      expect(candidates.length, `route_type ${routeType}`).toBe(2)
      expect(candidates[0].routeMode).toBe(mode)
    }

    for (const routeType of ["8", "9", "10", "100", "500", "600", "800", "900", "not-a-number"]) {
      const feed = parseGtfsScheduleZip(sampleFeed(routeType))
      expect(findGtfsRouteCandidates(feed, {
        mode: "rail",
        from: [-122.3321, 47.6062],
        to: [-122.3, 47.635],
        date: "2031-06-09",
      }), `route_type ${routeType}`).toEqual([])
    }
  })

  it("rejects unsupported or malformed feeds and never fabricates an unmatched path", () => {
    expect(() => parseGtfsScheduleZip(strToU8("not a zip"))).toThrow("not a readable GTFS ZIP")
    const feed = parseGtfsScheduleZip(sampleFeed())
    expect(findGtfsRouteCandidates(feed, { mode: "bus", from: [-122.3321, 47.6062], to: [-122.3, 47.635], date: "2031-06-09" })).toEqual([])
    expect(findGtfsRouteCandidates(feed, { mode: "rail", from: [-122.4, 47.6], to: [-122.3, 47.7], date: "2031-06-09" })).toEqual([])
  })
})
