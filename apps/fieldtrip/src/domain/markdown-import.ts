import { sha256 } from "@noble/hashes/sha2.js"
import type {
  Activity,
  ActivityKind,
  DayPlan,
  Evidence,
  Priority,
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
  window: string
  title: string
  priority: Priority
  prioritySource: string
  kind: ActivityKind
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
    /\b(flight|train|rail|subway|metro|bus|shuttle|ropeway|walk|transfer|ferry|taxi|jr)\b|→/i.test(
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
  return "place"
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
    if ([day, window, activity, rank].every((value) => value >= 0)) {
      columnIndexes = { day, window, activity, priority: rank }
      tableStart = index + 1
      break
    }
  }
  if (!columnIndexes || tableStart < 0)
    throw new Error(
      "No supported itinerary table was found. Include Day, time window, activity, and priority columns."
    )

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
      columnIndexes.priority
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
    rows.push({
      day,
      window,
      title,
      priority: priority(prioritySource),
      prioritySource,
      kind: activityKind(title),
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
    note: "Imported locally as a draft. Schedule windows and activity descriptions are user-provided and were not independently verified.",
  }
  const activitiesByDay = new Map<number, Activity[]>()
  for (const [index, row] of parsed.rows.entries()) {
    const activity: Activity = {
      id: `md-activity-${index + 1}`,
      placeId: null,
      title: row.title,
      localTitle: null,
      kind: row.kind,
      priority: row.priority,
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
      branchKind: "main",
      reason: `Imported locally · source priority: ${row.prioritySource || "not provided"}.`,
      notes:
        "The source window is not a verified event time or travel duration. Place identity, route, operating hours, ticket cost, and family access remain unknown until sourced.",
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
      label: `Day ${number}`,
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
  const createdAt = (options.now ?? new Date()).toISOString()
  const scenarioId = `baseline:${tripId}`
  return {
    id: tripId,
    name,
    timezone: options.timezone,
    locale: /[\uac00-\ud7af]/.test(parsed.title) ? "ko" : "en",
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
    places: [],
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
