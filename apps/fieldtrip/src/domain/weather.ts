import type { Locale } from "./labels"

export const openMeteoAttributionUrl = "https://open-meteo.com/en/docs"
export const openMeteoLicenseUrl = "https://open-meteo.com/en/license"
export const openMeteoTermsUrl = "https://open-meteo.com/en/terms"
const forecastDays = 16

export type WeatherForecast = {
  date: string
  weatherCode: number | null
  maximumCelsius: number | null
  minimumCelsius: number | null
  precipitationProbability: number | null
  snowfallCentimeters: number | null
  maximumWindKmh: number | null
  fetchedAt: string
  sourceUrl: string
}

export type WeatherUnavailableReason = "past" | "beyond-window" | "invalid-date" | "invalid-timezone" | "no-coordinates" | "no-data"
export type WeatherLookup = { status: "forecast"; value: WeatherForecast } | { status: "unavailable"; reason: WeatherUnavailableReason }

function dateInTimeZone(now: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now)
  const values = new Map(parts.map((part) => [part.type, part.value]))
  return `${values.get("year")}-${values.get("month")}-${values.get("day")}`
}

function isCalendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function weatherUnavailableReason(
  visitDate: string,
  timezone: string,
  coordinate: [number, number] | null | undefined,
  now = new Date(),
): WeatherUnavailableReason | null {
  if (!coordinate || !Number.isFinite(coordinate[0]) || !Number.isFinite(coordinate[1]) || coordinate[0] < -180 || coordinate[0] > 180 || coordinate[1] < -90 || coordinate[1] > 90) return "no-coordinates"
  if (!isCalendarDate(visitDate)) return "invalid-date"
  let today: string
  try {
    today = dateInTimeZone(now, timezone)
  } catch {
    return "invalid-timezone"
  }
  if (visitDate < today) return "past"
  const lastForecastDate = new Date(`${today}T00:00:00.000Z`)
  lastForecastDate.setUTCDate(lastForecastDate.getUTCDate() + forecastDays - 1)
  if (visitDate > lastForecastDate.toISOString().slice(0, 10)) return "beyond-window"
  return null
}

export function openMeteoForecastUrl(latitude: number, longitude: number, timezone: string) {
  const url = new URL("https://api.open-meteo.com/v1/forecast")
  url.searchParams.set("latitude", String(latitude))
  url.searchParams.set("longitude", String(longitude))
  url.searchParams.set("daily", "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,snowfall_sum,wind_speed_10m_max")
  url.searchParams.set("forecast_days", String(forecastDays))
  url.searchParams.set("timezone", timezone)
  return url
}

export function weatherCondition(code: number | null, locale: Locale) {
  const descriptions: Record<number, [string, string]> = {
    0: ["Clear", "맑음"], 1: ["Mainly clear", "대체로 맑음"], 2: ["Partly cloudy", "구름 조금"], 3: ["Overcast", "흐림"],
    45: ["Fog", "안개"], 48: ["Rime fog", "착빙 안개"],
    51: ["Light drizzle", "약한 이슬비"], 53: ["Drizzle", "이슬비"], 55: ["Dense drizzle", "강한 이슬비"], 56: ["Freezing drizzle", "어는 이슬비"], 57: ["Heavy freezing drizzle", "강한 어는 이슬비"],
    61: ["Light rain", "약한 비"], 63: ["Rain", "비"], 65: ["Heavy rain", "강한 비"], 66: ["Freezing rain", "어는 비"], 67: ["Heavy freezing rain", "강한 어는 비"],
    71: ["Light snow", "약한 눈"], 73: ["Snow", "눈"], 75: ["Heavy snow", "강한 눈"], 77: ["Snow grains", "싸락눈"],
    80: ["Light rain showers", "약한 소나기"], 81: ["Rain showers", "소나기"], 82: ["Heavy rain showers", "강한 소나기"], 85: ["Snow showers", "눈 소나기"], 86: ["Heavy snow showers", "강한 눈 소나기"],
    95: ["Thunderstorm", "뇌우"], 96: ["Thunderstorm with hail", "우박을 동반한 뇌우"], 99: ["Severe thunderstorm with hail", "강한 우박 뇌우"],
  }
  return code === null ? (locale === "ko" ? "기상 상태 미확인" : "Condition unknown") : descriptions[code]?.[locale === "ko" ? 1 : 0] ?? (locale === "ko" ? `WMO 코드 ${code}` : `WMO code ${code}`)
}

export function weatherUnavailableCopy(reason: WeatherUnavailableReason, locale: Locale) {
  const copy: Record<WeatherUnavailableReason, [string, string]> = {
    past: ["Forecast is unavailable for a past date.", "지난 날짜의 예보는 제공되지 않습니다."],
    "beyond-window": ["Outside the 16-day forecast window. Weather stays unknown.", "16일 예보 범위를 벗어났습니다. 날씨는 미확인으로 둡니다."],
    "invalid-date": ["Trip date is invalid; weather stays unknown.", "여행 날짜가 올바르지 않습니다. 날씨는 미확인입니다."],
    "invalid-timezone": ["Trip time zone is invalid; weather stays unknown.", "여행 시간대가 올바르지 않습니다. 날씨는 미확인입니다."],
    "no-coordinates": ["A sourced map coordinate is needed for a forecast.", "예보를 보려면 출처가 있는 지도 좌표가 필요합니다."],
    "no-data": ["The provider returned no forecast for this date.", "제공처가 이 날짜의 예보를 반환하지 않았습니다."],
  }
  return copy[reason][locale === "ko" ? 1 : 0]
}
