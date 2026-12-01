import { describe, expect, it, vi } from "vitest"
import { weatherCondition, weatherUnavailableReason } from "../src/domain/weather"
import { fetchOpenMeteoForecastDay } from "../src/services/open-meteo"

const now = new Date("2026-11-27T23:30:00.000Z")

describe("optional weather forecast", () => {
  it("uses the trip time zone and keeps dates outside the 16-day window unknown", () => {
    const coordinate: [number, number] = [141.35, 43.06]
    expect(weatherUnavailableReason("2026-11-28", "Asia/Tokyo", coordinate, now)).toBeNull()
    expect(weatherUnavailableReason("2026-12-13", "Asia/Tokyo", coordinate, now)).toBeNull()
    expect(weatherUnavailableReason("2026-12-14", "Asia/Tokyo", coordinate, now)).toBe("beyond-window")
    expect(weatherUnavailableReason("2026-11-27", "Asia/Tokyo", coordinate, now)).toBe("past")
    expect(weatherUnavailableReason("2026-11-28", "Not/AZone", coordinate, now)).toBe("invalid-timezone")
    expect(weatherUnavailableReason("2026-02-30", "Asia/Tokyo", coordinate, now)).toBe("invalid-date")
    expect(weatherUnavailableReason("2026-11-28", "Asia/Tokyo", null, now)).toBe("no-coordinates")
    expect(weatherUnavailableReason("2026-11-28", "Asia/Tokyo", [181, 43], now)).toBe("no-coordinates")
  })

  it("does not contact the provider outside its forecast horizon", async () => {
    const fetcher = vi.fn<typeof fetch>()
    const result = await fetchOpenMeteoForecastDay("2026-12-14", "Asia/Tokyo", [141.35, 43.06], { now, fetcher })
    expect(result).toEqual({ status: "unavailable", reason: "beyond-window" })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it("sends only coordinates and forecast settings, then parses the matching trip day", async () => {
    let requestedUrl: URL | null = null
    const fetcher: typeof fetch = async (input) => {
      requestedUrl = new URL(input instanceof Request ? input.url : input.toString())
      return new Response(JSON.stringify({
        daily: {
          time: ["2026-11-28", "2026-11-29"],
          weather_code: [71, 3],
          temperature_2m_max: [2.4, 4.8],
          temperature_2m_min: [-5.2, -1.1],
          precipitation_probability_max: [65, 10],
          snowfall_sum: [3.2, 0],
          wind_speed_10m_max: [22.1, 14.4],
        },
      }), { status: 200, headers: { "Content-Type": "application/json" } })
    }

    const result = await fetchOpenMeteoForecastDay("2026-11-28", "Asia/Tokyo", [141.35, 43.06], { now, fetcher })
    expect(requestedUrl?.origin).toBe("https://api.open-meteo.com")
    expect(requestedUrl?.searchParams.get("latitude")).toBe("43.06")
    expect(requestedUrl?.searchParams.get("longitude")).toBe("141.35")
    expect(requestedUrl?.searchParams.get("timezone")).toBe("Asia/Tokyo")
    expect(requestedUrl?.searchParams.get("forecast_days")).toBe("16")
    expect([...requestedUrl!.searchParams.keys()].sort()).toEqual(["daily", "forecast_days", "latitude", "longitude", "timezone"])
    expect(result).toMatchObject({
      status: "forecast",
      value: {
        date: "2026-11-28",
        weatherCode: 71,
        maximumCelsius: 2.4,
        minimumCelsius: -5.2,
        precipitationProbability: 65,
        snowfallCentimeters: 3.2,
        maximumWindKmh: 22.1,
        sourceUrl: "https://open-meteo.com/en/docs",
      },
    })
  })

  it("keeps missing days unknown and localizes weather-code descriptions", async () => {
    const fetcher: typeof fetch = async () => new Response(JSON.stringify({ daily: { time: ["2026-11-29"], weather_code: [0] } }), { status: 200 })
    const result = await fetchOpenMeteoForecastDay("2026-11-28", "Asia/Tokyo", [141.35, 43.06], { now, fetcher })
    expect(result).toEqual({ status: "unavailable", reason: "no-data" })
    expect(weatherCondition(71, "en")).toBe("Light snow")
    expect(weatherCondition(71, "ko")).toBe("약한 눈")
    expect(weatherCondition(999, "en")).toBe("WMO code 999")
  })
})
