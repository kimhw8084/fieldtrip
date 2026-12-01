import { z } from "zod"
import { openMeteoAttributionUrl, openMeteoForecastUrl, weatherUnavailableReason, type WeatherLookup } from "../domain/weather"

const dailyForecastSchema = z.object({
  daily: z.object({
    time: z.array(z.string()),
    weather_code: z.array(z.number().int()).optional(),
    temperature_2m_max: z.array(z.number().nullable()).optional(),
    temperature_2m_min: z.array(z.number().nullable()).optional(),
    precipitation_probability_max: z.array(z.number().nullable()).optional(),
    snowfall_sum: z.array(z.number().nullable()).optional(),
    wind_speed_10m_max: z.array(z.number().nullable()).optional(),
  }),
})

function valueAt(values: (number | null)[] | undefined, index: number) {
  const value = values?.[index]
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

export async function fetchOpenMeteoForecastDay(
  visitDate: string,
  timezone: string,
  coordinate: [number, number] | null | undefined,
  options: { now?: Date; fetcher?: typeof fetch } = {},
): Promise<WeatherLookup> {
  const unavailable = weatherUnavailableReason(visitDate, timezone, coordinate, options.now)
  if (unavailable) return { status: "unavailable", reason: unavailable }
  if (!coordinate) return { status: "unavailable", reason: "no-coordinates" }

  const url = openMeteoForecastUrl(coordinate[1], coordinate[0], timezone)
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), 12_000)
  try {
    const response = await (options.fetcher ?? fetch)(url, {
      signal: controller.signal,
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
    })
    if (!response.ok) throw new Error("Weather provider request failed.")
    const parsed = dailyForecastSchema.safeParse(await response.json())
    if (!parsed.success) throw new Error("Weather provider returned an unsupported response.")
    const index = parsed.data.daily.time.indexOf(visitDate)
    if (index < 0) return { status: "unavailable", reason: "no-data" }
    const daily = parsed.data.daily
    const weatherCode = valueAt(daily.weather_code, index)
    const maximumCelsius = valueAt(daily.temperature_2m_max, index)
    const minimumCelsius = valueAt(daily.temperature_2m_min, index)
    const precipitationProbability = valueAt(daily.precipitation_probability_max, index)
    const snowfallCentimeters = valueAt(daily.snowfall_sum, index)
    const maximumWindKmh = valueAt(daily.wind_speed_10m_max, index)
    if ([weatherCode, maximumCelsius, minimumCelsius, precipitationProbability, snowfallCentimeters, maximumWindKmh].every((value) => value === null)) {
      return { status: "unavailable", reason: "no-data" }
    }
    return {
      status: "forecast",
      value: {
        date: visitDate,
        weatherCode,
        maximumCelsius,
        minimumCelsius,
        precipitationProbability,
        snowfallCentimeters,
        maximumWindKmh,
        fetchedAt: new Date().toISOString(),
        sourceUrl: openMeteoAttributionUrl,
      },
    }
  } finally {
    clearTimeout(timeoutId)
  }
}
