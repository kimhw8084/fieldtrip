import { zipSync, strToU8 } from "fflate"
import { describe, expect, it } from "vitest"
import { findGtfsRouteCandidates, parseGtfsScheduleZip } from "../src/domain/gtfs"

const feedFile = (contents: Record<string, string>) => new Uint8Array(zipSync(Object.fromEntries(Object.entries(contents).map(([name, text]) => [name, strToU8(text)]))))

function sampleFeed(routeType = "2", frequencyBased = false, nested = false) {
  const contents: Record<string, string> = {
    "agency.txt": "agency_id,agency_name,agency_url,agency_timezone\na1,Test Rail,https://rail.example,Asia/Tokyo\n",
    "stops.txt": [
      "stop_id,stop_name,stop_lat,stop_lon,platform_code",
      'origin,"札幌, 西口",43.0601,141.3501,2',
      'middle,"豊平川駅",43.0660,141.3620,1',
      'destination,"小樽駅",43.1972,140.9940,3',
    ].join("\n"),
    "routes.txt": `route_id,route_short_name,route_long_name,route_type\nr1,快速,札幌・小樽線,${routeType}\n`,
    "trips.txt": "route_id,service_id,trip_id,trip_headsign,direction_id,shape_id\nr1,weekday,t1,小樽,0,s1\nr1,weekday,t2,小樽,0,s1\n",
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
      "s1,43.0601,141.3501,1",
      "s1,43.0660,141.3620,2",
      "s1,43.1972,140.9940,3",
    ].join("\n"),
    "calendar.txt": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nweekday,1,1,1,1,1,0,0,20270101,20271231\n",
    "calendar_dates.txt": "service_id,date,exception_type\nweekday,20270210,2\nweekday,20270214,1\n",
    "feed_info.txt": "feed_publisher_name,feed_publisher_url,feed_lang,feed_start_date,feed_end_date,feed_version\n\"Hokkaido, Test Feed\",https://data.example,ja,20270101,20270430,4.0\n",
    "licenses.txt": "license_id,license_url\nCC BY 4.0,https://creativecommons.org/licenses/by/4.0/\n",
  }
  if (frequencyBased) contents["frequencies.txt"] = "trip_id,start_time,end_time,headway_secs\nt2,24:10:00,25:00:00,600\n"
  return feedFile(nested ? Object.fromEntries(Object.entries(contents).map(([name, text]) => [`gtfs/${name}`, text])) : contents)
}

describe("local GTFS schedule and geometry references", () => {
  it("parses a UTF-8 feed and quoted comma fields without sending network requests", () => {
    const feed = parseGtfsScheduleZip(sampleFeed())
    expect(feed.summary).toMatchObject({
      publisherName: "Hokkaido, Test Feed",
      publisherUrl: "https://data.example",
      language: "ja",
      startDate: "2027-01-01",
      endDate: "2027-04-30",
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
      from: [141.3501, 43.0601],
      to: [140.994, 43.1972],
      date: "2027-02-09",
      targetTime: "09:08",
    })
    expect(candidates).toHaveLength(2)
    expect(candidates[0]).toMatchObject({
      routeName: "快速",
      headsign: "小樽",
      originName: "札幌, 西口",
      originPlatform: "2",
      destinationName: "小樽駅",
      destinationPlatform: "3",
      departure: "09:10",
      arrival: "09:45",
      durationMinutes: 35,
      serviceState: "active",
      feedCoverage: "covered",
      geometry: [[141.3501, 43.0601], [141.362, 43.066], [140.994, 43.1972]],
    })
    expect(candidates[1]).toMatchObject({ departure: "00:10 (+1d)", arrival: "00:45 (+1d)", durationMinutes: 35 })
  })

  it("honors service exceptions, feed validity, and travel direction", () => {
    const feed = parseGtfsScheduleZip(sampleFeed())
    const input = { mode: "rail" as const, from: [141.3501, 43.0601] as [number, number], to: [140.994, 43.1972] as [number, number] }
    expect(findGtfsRouteCandidates(feed, { ...input, date: "2027-02-10" })[0]?.serviceState).toBe("inactive")
    expect(findGtfsRouteCandidates(feed, { ...input, date: "2027-02-14" })[0]?.serviceState).toBe("active")
    expect(findGtfsRouteCandidates(feed, { ...input, date: "2027-05-01" })[0]?.feedCoverage).toBe("outside")
    expect(findGtfsRouteCandidates(feed, { ...input, from: input.to, to: input.from, date: "2027-02-09" })).toEqual([])
  })

  it("keeps frequency-based trips from implying fixed departures, and accepts one safe zip root", () => {
    const feed = parseGtfsScheduleZip(sampleFeed("2", true, true))
    const candidates = findGtfsRouteCandidates(feed, {
      mode: "rail",
      from: [141.3501, 43.0601],
      to: [140.994, 43.1972],
      date: "2027-02-09",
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
        from: [141.3501, 43.0601],
        to: [140.994, 43.1972],
        date: "2027-02-09",
      })
      expect(candidates.length, `route_type ${routeType}`).toBe(2)
      expect(candidates[0].routeMode).toBe(mode)
    }

    for (const routeType of ["8", "9", "10", "100", "500", "600", "800", "900", "not-a-number"]) {
      const feed = parseGtfsScheduleZip(sampleFeed(routeType))
      expect(findGtfsRouteCandidates(feed, {
        mode: "rail",
        from: [141.3501, 43.0601],
        to: [140.994, 43.1972],
        date: "2027-02-09",
      }), `route_type ${routeType}`).toEqual([])
    }
  })

  it("rejects unsupported or malformed feeds and never fabricates an unmatched path", () => {
    expect(() => parseGtfsScheduleZip(strToU8("not a zip"))).toThrow("not a readable GTFS ZIP")
    const feed = parseGtfsScheduleZip(sampleFeed())
    expect(findGtfsRouteCandidates(feed, { mode: "bus", from: [141.3501, 43.0601], to: [140.994, 43.1972], date: "2027-02-09" })).toEqual([])
    expect(findGtfsRouteCandidates(feed, { mode: "rail", from: [139, 35], to: [140, 36], date: "2027-02-09" })).toEqual([])
  })
})
