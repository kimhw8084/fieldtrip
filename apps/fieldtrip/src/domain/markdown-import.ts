import { sha256 } from "@noble/hashes/sha2.js"
import { isSourceAddressField } from "./source-normalization"
import type {
  Activity,
  ActivityKind,
  DayPlan,
  Evidence,
  Place,
  Priority,
  TransportMode,
  Trip,
} from "./model"

const maxMarkdownBytes = 2_000_000
const monthNumber = new Map([
  ["jan", 1],
  ["january", 1],
  ["feb", 2],
  ["february", 2],
  ["mar", 3],
  ["march", 3],
  ["apr", 4],
  ["april", 4],
  ["may", 5],
  ["jun", 6],
  ["june", 6],
  ["jul", 7],
  ["july", 7],
  ["aug", 8],
  ["august", 8],
  ["sep", 9],
  ["sept", 9],
  ["september", 9],
  ["oct", 10],
  ["october", 10],
  ["nov", 11],
  ["november", 11],
  ["dec", 12],
  ["december", 12],
])

type DayToken = { number: number; month?: number; day?: number }
type ParsedRow = {
  day: DayToken
  dayLabel: string | null
  window: string
  title: string
  priority: Priority
  prioritySource: string
  priorityEvidenceStatus: "planned" | "unknown"
  kind: ActivityKind
  transportMode: TransportMode | null
  sourceModeLabel: string | null
  placeLabel: string | null
  placeAddress: string | null
  endpoints: { from: string | null; to: string | null } | null
  start: string | null
  end: string | null
}
type ParsedMarkdown = {
  title: string
  timezone: string | null
  rows: ParsedRow[]
}

export interface MarkdownItineraryPreview {
  suggestedName: string
  suggestedTimezone: string | null
  dayCount: number
  activityCount: number
  firstMonthDay: { month: number; day: number } | null
}

export interface MarkdownImportOptions {
  name: string
  firstDate: string
  timezone: string
  fileName?: string
  now?: Date
}

function sha256Hex(value: string): string {
  return Array.from(sha256(new TextEncoder().encode(value)), (part) =>
    part.toString(16).padStart(2, "0")
  ).join("")
}

function toText(value: string): string {
  return value
    .replace(/<br\s*\/?\s*>/gi, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]*>/g, "")
    .replace(/\\([^\w\s])/g, "$1")
    .replace(/[`*_~]/g, "")
    .replace(/\s+/g, " ")
    .trim()
}

function cells(line: string): string[] {
  const source = line.trim().replace(/^\|/, "").replace(/\|$/, "")
  const result: string[] = []
  let cell = ""
  let escaped = false
  for (const character of source) {
    if (escaped) {
      cell += character
      escaped = false
      continue
    }
    if (character === "\\") {
      escaped = true
      continue
    }
    if (character === "|") {
      result.push(cell.trim())
      cell = ""
      continue
    }
    cell += character
  }
  if (escaped) cell += "\\"
  result.push(cell.trim())
  return result
}

function isSeparator(line: string): boolean {
  return /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/.test(line.trim())
}

function placeColumn(headers: string[]): number {
  return headers.findIndex((header) => /^(?:place|place name|location|venue|stop name|site|장소|장소명|위치|방문지|방문 장소)$/iu.test(header.trim()))
}

function addressColumn(headers: string[]): number {
  return headers.findIndex((header) => isSourceAddressField(header) || /^(?:place|venue)_address$/iu.test(header.normalize("NFKC").replace(/([a-z0-9])([A-Z])/gu, "$1_$2").trim().replace(/[\s-]+/gu, "_").toLowerCase()) || /^(?:주소|도로명주소|상세주소|장소주소)$/u.test(header.trim().replace(/\s+/gu, "")))
}

function parseDay(value: string, previous: DayToken | null): DayToken | null {
  const source = toText(value)
  if (!source && previous) return previous
  const match = source.match(
    /^(?:day\s*)?(\d{1,2})(?:\s+([a-z]+)\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?)?$/i
  )
  if (!match) return null
  const number = Number(match[1])
  if (number < 1 || number > 31) return null
  if (match[2]) {
    const month = monthNumber.get(match[2].toLowerCase())
    const day = Number(match[3])
    if (!month || day < 1 || day > 31) return null
    return { number, month, day }
  }
  if (previous?.number === number) return previous
  return { number }
}

function parseTimeWindow(value: string): {
  start: string | null
  end: string | null
} {
  const source = toText(value)
  const pair = source.match(
    /(?:^|\s)(\d{1,2}:\d{2})\s*(?:–|—|\bto\b|-)\s*(\d{1,2}:\d{2})(?:\s|$)/i
  )
  const single = source.match(/(?:^|\s)after\s+(\d{1,2}:\d{2})(?:\s|$)/i)
  const valid = (time: string | undefined) => {
    if (!time) return null
    const [hours, minutes] = time.split(":").map(Number)
    if (hours > 23 || minutes > 59) return null
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`
  }
  if (pair) return { start: valid(pair[1]), end: valid(pair[2]) }
  return { start: valid(single?.[1]), end: null }
}

function activityKind(title: string): ActivityKind {
  if (
    /\b(flight|plane|train|rail|subway|metro|bus|shuttle|rope(?:way)?|walk|transfer|ferry|taxi|jr)\b|→/i.test(
      title
    )
  )
    return "transport"
  if (
    /\b(breakfast|lunch|dinner|meal|restaurant|ramen|curry|crab|parfait|cafe|snack|food)\b/i.test(
      title
    )
  )
    return "meal"
  if (
    /\b(rest|nap|hotel|onsen|warm|warming|sleep|check[- ]?in|check[- ]?out|pack)\b/i.test(
      title
    )
  )
    return "rest"
  if (
    /\b(check[- ]?in|check[- ]?out|luggage|bags?|ticket|airport)\b/i.test(title)
  )
    return "logistics"
  if (/\bnight\b/i.test(title)) return "event"
  return "place"
}

function sourceTransportMode(value: string): TransportMode | null {
  const source = toText(value).normalize("NFKC").toLocaleLowerCase()
  const token = source.match(/^[\p{L}\p{N}]+/u)?.[0] ?? source
  const aliases: Record<string, TransportMode> = {
    walk: "walk", walking: "walk", 도보: "walk", 걷기: "walk", 徒歩: "walk",
    jr: "rail", rail: "rail", train: "rail", railway: "rail", 철도: "rail", 기차: "rail", 전철: "rail", 鉄道: "rail", 電車: "rail",
    metro: "metro", subway: "metro", 지하철: "metro", 地下鉄: "metro",
    bus: "bus", 버스: "bus", バス: "bus",
    shuttle: "shuttle", 셔틀: "shuttle",
    rope: "ropeway", ropeway: "ropeway", cablecar: "ropeway", 로프웨이: "ropeway", 케이블카: "ropeway", ロープウェイ: "ropeway",
    ferry: "ferry", 페리: "ferry", フェリー: "ferry",
    flight: "flight", plane: "flight", airplane: "flight", 항공: "flight", 비행기: "flight", 航空: "flight",
    bike: "bike", bicycle: "bike", 자전거: "bike",
    drive: "drive", car: "drive", 자동차: "drive",
    taxi: "taxi", 택시: "taxi", タクシー: "taxi",
    transfer: "transfer", 환승: "transfer", 乗換: "transfer",
  }
  return aliases[source] ?? aliases[token] ?? null
}

function explicitEndpoints(value: string): { from: string | null; to: string | null } | null {
  const source = toText(value).normalize("NFKC")
  const matches = [...source.matchAll(/→|->|⇒|➔/gu)]
  if (matches.length !== 1) return null
  const match = matches[0]
  const offset = match.index
  if (offset === undefined) return null
  const left = source.slice(0, offset)
  const right = source.slice(offset + match[0].length)
  const cleanEndpoint = (value: string, side: "from" | "to") => {
    let endpoint = value
      .split(/[·•]/u, 1)[0]
      .split(/[（(,，;；]/u, 1)[0]
      .trim()
    if (side === "from") {
      endpoint = endpoint.replace(/^[A-Z]{2}\d{1,4}\s+/i, "")
      endpoint = endpoint.replace(/^(?:JR|rail|train|metro|subway|bus|taxi|walk|flight|plane)\s+/i, "")
    } else {
      endpoint = endpoint.replace(/\s+(?:direct(?:ly)?|daytime|nighttime|viewing|photos?|snack|target|goal|planned|conditional|assumed|by (?:car|taxi|bus)|taxi|bus|shuttle|train|JR)\b.*$/iu, "")
      endpoint = endpoint.replace(/\s+(?:직행차|직행|주간 관람|야간 관람|사진|간식 선택|목표|계획값|조건부|가정|연결 조건부|집결|출발 준비).*$/u, "")
    }
    return endpoint.replace(/[\s·•,，;；:：.!?。！？]+$/u, "").trim().slice(0, 120)
  }
  const asPlaceEndpoint = (raw: string, side: "from" | "to") => {
    const endpoint = cleanEndpoint(raw, side)
    if (endpoint.length < 2 || isTransportOnlyEndpoint(endpoint)) return null
    return endpoint
  }
  const from = asPlaceEndpoint(left, "from")
  const to = asPlaceEndpoint(right, "to")
  if (!from && !to) return null
  return { from, to }
}

function isTransportOnlyEndpoint(value: string): boolean {
  const endpoint = value.normalize("NFKC").trim().toLocaleLowerCase()
  if (/^(?:(?:jr|coastal|airport|city|local|express|rapid|shuttle)\s+)*(?:train|rail|railway|subway|metro|bus|taxi|flight|airplane|plane|ferry|shuttle|ropeway|cable car|walk|walking|transfer|station)$/iu.test(endpoint)) return true
  return /^[\p{L}\p{N}\s·-]{0,32}(?:열차|기차|철도|전철|지하철|버스|택시|항공편|항공|비행기|페리|셔틀|로프웨이|케이블카|徒歩|電車|鉄道|地下鉄|バス|タクシー|フェリー|ロープウェイ)$/u.test(endpoint)
}

function endpointKey(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "")
}

function priority(value: string): Priority {
  const source = toText(value).toUpperCase()
  if (/\bP0\b/.test(source))
    return /\bFLEXIBLE\b/.test(source) ? "strong" : "core"
  if (/\bP1\b/.test(source)) return "strong"
  if (/\bP2\b/.test(source)) return "optional"
  if (/\bRECOVERY\b/.test(source)) return "recovery"
  return "optional"
}

function priorityEvidenceStatus(value: string): "planned" | "unknown" {
  return /\b(?:P0|P1|P2|RECOVERY)\b/i.test(toText(value)) ? "planned" : "unknown"
}

function parseSectionHeading(
  heading: string,
  ordinal: number
): { day: DayToken; label: string } | null {
  const source = toText(heading)
  const explicitDay = source.match(/^day\s*(\d{1,2})\b/i)
  const monthDay = source.match(/^(\d{1,2})\s*\/\s*(\d{1,2})(?:\s|$)/)
  const namedMonthDay = source.match(
    /^(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:\s|$)/i
  )
  const month = monthDay
    ? Number(monthDay[1])
    : namedMonthDay
      ? monthNumber.get(namedMonthDay[1].slice(0, 3).toLowerCase()) ?? null
      : null
  const dateDay = monthDay
    ? Number(monthDay[2])
    : namedMonthDay
      ? Number(namedMonthDay[2])
      : null
  const number = explicitDay ? Number(explicitDay[1]) : ordinal
  if ((!explicitDay && !monthDay && !namedMonthDay) || number < 1 || number > 31) return null
  const label = source
    .replace(/^day\s*\d{1,2}\s*[:—–-]?\s*/i, "")
    .replace(/^\d{1,2}\s*\/\s*\d{1,2}\s*/, "")
    .replace(/^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d{1,2}\s*/i, "")
    .replace(/^[·•—–: -]+/, "")
    .trim()
  return {
    day: { number, ...(month && dateDay ? { month, day: dateDay } : {}) },
    label: label || `Day ${number}`,
  }
}

function parseSectionedMarkdown(
  lines: string[],
  title: string,
  timezone: string | null
): ParsedMarkdown {
  const rows: ParsedRow[] = []
  let currentDay: { day: DayToken; label: string } | null = null
  let sectionOrdinal = 0
  let columns: { window: number; mode: number; activity: number; priority: number; place: number; address: number } | null = null

  for (let index = 0; index < lines.length; index += 1) {
    const heading = lines[index].match(/^##\s+(.+?)\s*$/)
    if (heading) {
      if (heading[1].trim() === "근거" || /^(?:evidence|sources?)\b/i.test(heading[1])) {
        currentDay = null
        columns = null
        continue
      }
      const parsed = parseSectionHeading(heading[1], sectionOrdinal + 1)
      if (parsed) {
        currentDay = parsed
        sectionOrdinal = Math.max(sectionOrdinal + 1, parsed.day.number)
        columns = null
      } else {
        currentDay = null
        columns = null
      }
      continue
    }
    if (!currentDay || !lines[index].trim().startsWith("|")) continue

    if (!columns) {
      const headers = cells(lines[index])
        .map(toText)
        .map((header) => header.toLowerCase())
      const window = headers.findIndex((header) => /time|window|시간|시각/.test(header))
      const activity = headers.findIndex((header) => /activity|transfer|stop|itinerary item|경험|행동|내용|일정/.test(header))
      const mode = headers.findIndex((header) => /mode|transport|수단|교통/.test(header))
      const priorityColumn = headers.findIndex((header) => /priority|우선순위/.test(header))
      const place = placeColumn(headers)
      const address = addressColumn(headers)
      if (window < 0 || activity < 0) continue
      columns = { window, mode, activity, priority: priorityColumn, place, address }
      continue
    }

    const line = lines[index].trim()
    if (isSeparator(line)) continue
    const row = cells(line)
    const maxIndex = Math.max(columns.window, columns.mode, columns.activity, columns.priority, columns.place, columns.address)
    if (row.length <= maxIndex) continue
    const activity = toText(row[columns.activity]).slice(0, 500)
    if (!activity) continue
    const mode = columns.mode >= 0 ? toText(row[columns.mode]).slice(0, 100) : ""
    const sourcePriority = columns.priority >= 0 ? toText(row[columns.priority]).slice(0, 300) : ""
    const window = toText(row[columns.window]).slice(0, 300)
    const times = parseTimeWindow(window)
    rows.push({
      day: currentDay.day,
      dayLabel: currentDay.label,
      window,
      title: activity.slice(0, 500),
      priority: priority(sourcePriority),
      prioritySource: sourcePriority,
      priorityEvidenceStatus: priorityEvidenceStatus(sourcePriority),
      kind: activityKind(mode ? `${mode} ${activity}` : activity),
      transportMode: sourceTransportMode(mode || activity),
      sourceModeLabel: mode || null,
      placeLabel: columns.place >= 0 ? toText(row[columns.place]).slice(0, 500) || null : null,
      placeAddress: columns.address >= 0 ? toText(row[columns.address]).slice(0, 800) || null : null,
      endpoints: explicitEndpoints(activity),
      start: times.start,
      end: times.end,
    })
    if (rows.length > 1000) throw new Error("Markdown itinerary contains more than 1,000 activities.")
  }

  if (!rows.length) {
    throw new Error("No supported itinerary table was found. Include Day, time window, activity, and priority columns, or dated headings with time, mode, and activity columns.")
  }
  return { title, timezone, rows }
}

function parseMarkdown(source: string): ParsedMarkdown {
  if (new TextEncoder().encode(source).byteLength > maxMarkdownBytes)
    throw new Error("Markdown itinerary exceeds the 2 MB import limit.")
  if (source.includes("\u0000"))
    throw new Error("Markdown itinerary contains an invalid null character.")
  const title = toText(
    source.match(/^#\s+(.+)$/m)?.[1] ?? "Imported itinerary draft"
  ).slice(0, 240)
  const timezoneMatch = source.match(
    /(?:date\s*\/\s*time|time\s*zone|timezone)(?:\s+local)?\s*[:=]?\s*([A-Z][A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)+)/i
  )
  const timezone = timezoneMatch?.[1] ?? null
  const lines = source.replace(/\r\n?/g, "\n").split("\n")
  let columnIndexes: {
    day: number
    window: number
    activity: number
    priority: number
    mode: number
    place: number
    address: number
  } | null = null
  let tableStart = -1
  for (let index = 0; index < lines.length; index += 1) {
    if (!lines[index].trim().startsWith("|")) continue
    const headers = cells(lines[index])
      .map(toText)
      .map((header) => header.toLowerCase())
    const day = headers.findIndex((header) => /^day(?:\s|$)/.test(header))
    const window = headers.findIndex((header) => /time|window/.test(header))
    const activity = headers.findIndex((header) =>
      /activity|transfer|stop|itinerary item/.test(header)
    )
    const rank = headers.findIndex((header) => /priority/.test(header))
    const mode = headers.findIndex((header) => /mode|transport|수단|교통/.test(header))
    const place = placeColumn(headers)
    const address = addressColumn(headers)
    if ([day, window, activity, rank].every((value) => value >= 0)) {
      columnIndexes = { day, window, activity, priority: rank, mode, place, address }
      tableStart = index + 1
      break
    }
  }
  if (!columnIndexes || tableStart < 0)
    return parseSectionedMarkdown(lines, title, timezone)

  const rows: ParsedRow[] = []
  let previousDay: DayToken | null = null
  for (let index = tableStart; index < lines.length; index += 1) {
    const line = lines[index].trim()
    if (!line.startsWith("|")) {
      if (rows.length) break
      continue
    }
    if (isSeparator(line)) continue
    const row = cells(line)
    const maxIndex = Math.max(
      columnIndexes.day,
      columnIndexes.window,
      columnIndexes.activity,
      columnIndexes.priority,
      columnIndexes.mode,
      columnIndexes.place,
      columnIndexes.address
    )
    if (row.length <= maxIndex) continue
    const title = toText(row[columnIndexes.activity]).slice(0, 500)
    if (!title) continue
    const day = parseDay(row[columnIndexes.day], previousDay)
    if (!day)
      throw new Error(
        `Itinerary row ${rows.length + 1} has an unreadable day label.`
      )
    if (previousDay && day.number < previousDay.number)
      throw new Error("Itinerary days must appear in chronological order.")
    previousDay = day
    const window = toText(row[columnIndexes.window]).slice(0, 300)
    const times = parseTimeWindow(window)
    const prioritySource = toText(row[columnIndexes.priority]).slice(0, 300)
    const sourceModeLabel = columnIndexes.mode >= 0 ? toText(row[columnIndexes.mode]).slice(0, 100) : ""
    rows.push({
      day,
      dayLabel: null,
      window,
      title,
      priority: priority(prioritySource),
      prioritySource,
      priorityEvidenceStatus: priorityEvidenceStatus(prioritySource),
      kind: activityKind(sourceModeLabel ? `${sourceModeLabel} ${title}` : title),
      transportMode: sourceTransportMode(sourceModeLabel || title),
      sourceModeLabel: sourceModeLabel || null,
      placeLabel: columnIndexes.place >= 0 ? toText(row[columnIndexes.place]).slice(0, 500) || null : null,
      placeAddress: columnIndexes.address >= 0 ? toText(row[columnIndexes.address]).slice(0, 800) || null : null,
      endpoints: explicitEndpoints(title),
      start: times.start,
      end: times.end,
    })
    if (rows.length > 1000)
      throw new Error("Markdown itinerary contains more than 1,000 activities.")
  }
  if (!rows.length) throw new Error("The itinerary table has no activity rows.")
  return { title, timezone, rows }
}

export function inspectMarkdownItinerary(
  source: string
): MarkdownItineraryPreview {
  const parsed = parseMarkdown(source)
  const firstDated = parsed.rows.find(
    (row) => row.day.month && row.day.day
  )?.day
  return {
    suggestedName: parsed.title,
    suggestedTimezone: parsed.timezone,
    dayCount: new Set(parsed.rows.map((row) => row.day.number)).size,
    activityCount: parsed.rows.length,
    firstMonthDay:
      firstDated?.month && firstDated.day
        ? { month: firstDated.month, day: firstDated.day }
        : null,
  }
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T12:00:00.000Z`)
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  )
}

function dateOffset(value: string, days: number): string {
  const parsed = new Date(`${value}T12:00:00.000Z`)
  parsed.setUTCDate(parsed.getUTCDate() + days)
  return parsed.toISOString().slice(0, 10)
}

function dayDate(token: DayToken, year: number, baseMonth: number): string {
  const dateYear =
    token.month !== undefined && token.month < baseMonth ? year + 1 : year
  const month = token.month ?? 1
  const day = token.day ?? 1
  const value = `${dateYear}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
  if (!validDate(value))
    throw new Error("An itinerary row contains an invalid calendar date.")
  return value
}

function mapDays(rows: ParsedRow[], firstDate: string): Map<number, string> {
  const firstYear = Number(firstDate.slice(0, 4))
  const firstMonth = Number(firstDate.slice(5, 7))
  const firstNumber = rows[0].day.number
  const dates = new Map<number, string>()
  const tokens = new Map<number, DayToken>()
  for (const row of rows) {
    const previous = tokens.get(row.day.number)
    if (!previous || (!previous.month && row.day.month))
      tokens.set(row.day.number, row.day)
  }
  for (const [number, token] of [...tokens.entries()].sort(
    ([left], [right]) => left - right
  )) {
    const offset = number - firstNumber
    if (offset < 0)
      throw new Error(
        "The first itinerary day must have the smallest day number."
      )
    const expected = dateOffset(firstDate, offset)
    const explicitDate =
      token.month && token.day ? dayDate(token, firstYear, firstMonth) : null
    const actual = explicitDate ?? expected
    if (offset === 0 && actual !== firstDate)
      throw new Error(
        "The selected trip start date does not match the first dated itinerary row."
      )
    const previousDate = [...dates.values()].at(-1)
    if (previousDate && actual <= previousDate)
      throw new Error(
        "Itinerary calendar dates must increase with each day number."
      )
    dates.set(number, actual)
  }
  if (dates.size > 1) {
    const values = [...dates.values()]
    if (values.some((value, index) => index > 0 && value <= values[index - 1]))
      throw new Error(
        "Itinerary calendar dates must increase with each day number."
      )
  }
  return dates
}

function hash(value: string): string {
  return sha256Hex(value)
}

export function importMarkdownItinerary(
  source: string,
  options: MarkdownImportOptions
): Trip {
  const parsed = parseMarkdown(source)
  const isKoreanSource = /[\uac00-\ud7af]/u.test(parsed.title)
  if (!validDate(options.firstDate))
    throw new Error(
      "Choose a valid trip start date before importing this draft."
    )
  try {
    new Intl.DateTimeFormat("en", { timeZone: options.timezone })
  } catch {
    throw new Error("Choose a valid time zone, such as Asia/Tokyo.")
  }
  const name = toText(options.name).slice(0, 240)
  if (!name) throw new Error("Enter a trip name before importing this draft.")
  const dates = mapDays(parsed.rows, options.firstDate)
  const sourceHash = hash(source)
  const tripId = `markdown-${crypto.randomUUID()}`
  const evidence: Evidence = {
    id: `markdown-source:${sourceHash.slice(0, 32)}`,
    field: "itinerary_markdown",
    sourceUrl: null,
    sourceName: (options.fileName ?? "Local Markdown itinerary").slice(0, 240),
    observedAt: (options.now ?? new Date()).toISOString(),
    validUntil: null,
    status: "planned",
    note: isKoreanSource
      ? "원본을 기기에서 초안으로 가져왔습니다. 일정 시간대와 활동 설명은 사용자가 제공한 내용이며 별도로 확인하지 않았습니다."
      : "Imported locally as a draft. Schedule windows and activity descriptions are user-provided and were not independently verified.",
  }
  const activitiesByDay = new Map<number, Activity[]>()
  const endpointPlaces = new Map<string, Place>()
  const importedAt = (options.now ?? new Date()).toISOString()
  const sourcePlaceId = (name: string, address: string | null, isEndpoint: boolean) => {
    const key = `${endpointKey(name)}\u0000${address ? endpointKey(address) : ""}`
    const existing = endpointPlaces.get(key)
    if (existing) return existing.id
    const id = `md-place-${hash(key).slice(0, 24)}`
    const sourceName = (options.fileName ?? "Local Markdown itinerary").slice(0, 240)
    const nameEvidence: Evidence = {
      id: `markdown-place:${hash(`${sourceHash}:${key}`).slice(0, 32)}`,
      field: isEndpoint ? "source_endpoint_name" : "source_place_name",
      sourceUrl: null,
      sourceName,
      observedAt: importedAt,
      validUntil: null,
      status: "planned",
      note: isKoreanSource
        ? isEndpoint
          ? "원본 일정의 명시적 화살표에서 추출한 장소 이름입니다. 장소 식별, 좌표, 출입구는 확인되지 않았습니다."
          : "원본 위치 열에서 가져온 장소 이름입니다. 좌표와 출입구는 확인되지 않았습니다."
        : isEndpoint
          ? "Place label extracted from an explicit itinerary arrow. Place identity, coordinates, and entrance remain unverified."
          : "Place label copied from an explicit source column. Coordinates and entrance remain unverified.",
    }
    const addressEvidence: Evidence[] = address ? [{
      id: `markdown-address:${hash(`${sourceHash}:${key}`).slice(0, 32)}`,
      field: "address",
      sourceUrl: null,
      sourceName,
      observedAt: importedAt,
      validUntil: null,
      status: "planned",
      note: isKoreanSource
        ? "원본 파일에 명시된 주소입니다. 장소 출입구와 현재 주소는 별도로 확인하지 않았습니다."
        : "Address copied from an explicit source column. The venue entrance and current address were not independently verified.",
    }] : []
    const place: Place = {
      id,
      name,
      localName: null,
      coordinate: null,
      coordinateKind: null,
      address,
      sourceUrl: null,
      evidence: [nameEvidence, ...addressEvidence],
      familyAccess: { stroller: null, carrier: null, elevator: null, restroom: null, feeding: null, warming: null, carSeat: null, seatBelt: null },
      photoIds: [],
    }
    endpointPlaces.set(key, place)
    return id
  }
  for (const [index, row] of parsed.rows.entries()) {
    const fromPlaceId = row.transportMode && row.endpoints?.from ? sourcePlaceId(row.endpoints.from, null, true) : null
    const toPlaceId = row.transportMode && row.endpoints?.to ? sourcePlaceId(row.endpoints.to, null, true) : null
    const activityPlaceId = row.placeLabel ? sourcePlaceId(row.placeLabel, row.placeAddress, false) : null
    const activity: Activity = {
      id: `md-activity-${index + 1}`,
      placeId: activityPlaceId,
      title: row.title,
      localTitle: null,
      kind: row.kind,
      priority: row.priority,
      priorityEvidenceStatus: row.priorityEvidenceStatus,
      status: "planned",
      targetStart: row.start,
      targetEnd: row.end,
      targetTimeText: row.window || null,
      timeStatus: row.start || row.end ? "planned" : "unknown",
      durationMinutes: null,
      delayMinutes: 0,
      fixed: false,
      fixedReason: null,
      openingWindow: null,
      dependencies: [],
      evidenceIds: [evidence.id],
      ...(row.transportMode ? { segments: [{
        id: `md-activity-${index + 1}:source-mode`,
        kind: row.transportMode === "walk" ? "walk" as const : "ride" as const,
        mode: row.transportMode,
        fromPlaceId,
        toPlaceId,
        departure: null,
        arrival: null,
        durationMinutes: null,
        durationStatus: "unknown" as const,
        distanceKm: null,
        geometry: null,
        geometryQuality: "unknown" as const,
        boardAt: null,
        exitAt: null,
        operatorPolicy: null,
        sourceUrl: null,
        sourceName: (options.fileName ?? "Imported Markdown itinerary").slice(0, 240),
        note: isKoreanSource
          ? row.endpoints
            ? `원본 교통수단 ${row.sourceModeLabel ?? row.transportMode}과 명시된 장소 이름을 보존했습니다${row.endpoints.from && row.endpoints.to ? " (출발지·도착지)" : ""}. 장소 식별, 좌표, 운행 시간표, 이동 시간, 거리, 경로 형상은 확인되지 않았습니다.`
            : `원본 교통수단 ${row.sourceModeLabel ?? row.transportMode}을 보존했습니다. 출발지, 도착지, 운행 시간표, 이동 시간, 거리, 경로 형상은 원본에 명시되지 않았습니다.`
          : row.endpoints
            ? `Source mode ${row.sourceModeLabel ?? row.transportMode} and explicit place labels retained${row.endpoints.from && row.endpoints.to ? " for origin and destination" : ""}. Place identity, coordinates, service schedule, travel duration, distance, and route geometry were not verified.`
            : `Source mode ${row.sourceModeLabel ?? row.transportMode} retained. Endpoints, service schedule, travel duration, distance, and route geometry were not specified.`,
      }] } : {}),
      branchKind: "main",
      reason: isKoreanSource
        ? `기기에서 가져옴 · 원본 우선순위: ${row.prioritySource || "미제공"}.`
        : `Imported locally · source priority: ${row.prioritySource || "not provided"}.`,
      notes: isKoreanSource
        ? "원본 시간대는 확인된 행사 시각이나 이동 시간이 아닙니다. 장소, 경로, 운영 시간, 티켓 비용, 가족 편의 정보는 출처로 확인될 때까지 미확인입니다."
        : "The source window is not a verified event time or travel duration. Place identity, route, operating hours, ticket cost, and family access remain unknown until sourced.",
      ...(row.transportMode ? {
        legacySource: {
          sourceRouteId: `markdown:${sourceHash}`,
          sourceRouteIndex: index,
        },
      } : {}),
    }
    const dayActivities = activitiesByDay.get(row.day.number) ?? []
    dayActivities.push(activity)
    activitiesByDay.set(row.day.number, dayActivities)
  }

  const days: DayPlan[] = [...activitiesByDay.entries()]
    .sort(([left], [right]) => left - right)
    .map(([number, activities]) => ({
      id: `md-day-${number}`,
      date: dates.get(number)!,
      label:
        parsed.rows.find((row) => row.day.number === number)?.dayLabel ||
        `Day ${number}`,
      startTime: null,
      endTime: null,
      protectedWindows: parsed.rows
        .filter(
          (row) =>
            row.day.number === number &&
            /\bprotected\b/i.test(row.title) &&
            /\b(rest|nap)\b/i.test(row.title)
        )
        .map((row) => {
          return [
            {
              start: row.start,
              end: row.end,
              kind: /\bnap\b/i.test(row.title)
                ? ("nap" as const)
                : ("rest" as const),
              label: row.title.slice(0, 240),
            },
          ]
        })
        .flat(),
      lastDeparture: null,
      activities,
      legs: [],
    }))
  const createdAt = importedAt
  const scenarioId = `baseline:${tripId}`
  return {
    id: tripId,
    name,
    timezone: options.timezone,
    locale: isKoreanSource ? "ko" : "en",
    archived: false,
    createdAt,
    baseScenarioId: scenarioId,
    activeScenarioId: scenarioId,
    scenarios: [
      {
        id: scenarioId,
        name: "Maximum plan",
        parentScenarioId: null,
        createdAt,
        immutable: true,
        days,
        edits: [],
      },
    ],
    places: [...endpointPlaces.values()],
    bookings: [],
    costs: [],
    evidence: [evidence],
    legacySource: {
      files: [
        {
          file: (options.fileName ?? "itinerary.md").slice(0, 240),
          sha256: sourceHash,
          payload: source,
        },
      ],
    },
  }
}
