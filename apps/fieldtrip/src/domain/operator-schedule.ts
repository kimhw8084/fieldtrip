import type { Evidence, EvidenceStatus, OperatorSchedule } from "./model"

export interface OperatorScheduleInput {
  departure: string
  arrival: string
  durationMinutes: string
  boardAt: string
  exitAt: string
  fareNote: string
  operatorPolicy: string
  status: EvidenceStatus
  sourceUrl: string
  sourceName: string
  fareSourceUrl: string
  fareSourceName: string
  checkedOn: string
  validUntil: string
}

export type OperatorScheduleResult =
  | { ok: true; schedule: OperatorSchedule; evidence: Evidence[] }
  | { ok: false; error: string }

const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const datePattern = /^\d{4}-\d{2}-\d{2}$/
const fields: (keyof OperatorSchedule)[] = ["departure", "arrival", "durationMinutes", "boardAt", "exitAt", "fareNote", "operatorPolicy"]

function isValidDate(value: string) {
  if (!datePattern.test(value)) return false
  const date = new Date(`${value}T12:00:00Z`)
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value
}

function safeSource(value: string) {
  if (!value) return { url: null, hostname: null }
  try {
    const url = new URL(value)
    if (url.protocol !== "https:" || url.username || url.password) return null
    return { url: url.href, hostname: url.hostname }
  } catch {
    return null
  }
}

export function buildOperatorSchedule(input: OperatorScheduleInput, makeId: () => string = () => crypto.randomUUID()): OperatorScheduleResult {
  const source = safeSource(input.sourceUrl.trim())
  if (!source) return { ok: false, error: "Use an HTTPS source without embedded credentials." }
  const fareSourceInput = input.fareSourceUrl.trim()
  const fareSource = fareSourceInput ? safeSource(fareSourceInput) : source
  if (!fareSource) return { ok: false, error: "Use an HTTPS fare source without embedded credentials." }
  if (input.departure && !timePattern.test(input.departure)) return { ok: false, error: "Departure must be a valid local time." }
  if (input.arrival && !timePattern.test(input.arrival)) return { ok: false, error: "Arrival must be a valid local time." }
  const durationText = input.durationMinutes.trim()
  const duration = durationText ? Number(durationText) : null
  if (duration !== null && (!Number.isInteger(duration) || duration < 0 || duration > 2880)) return { ok: false, error: "Duration must be a whole number from 0 to 2,880 minutes." }
  if (input.checkedOn && !isValidDate(input.checkedOn)) return { ok: false, error: "Enter a valid checked date." }
  if (input.validUntil && !isValidDate(input.validUntil)) return { ok: false, error: "Enter a valid expiry date." }
  if (input.checkedOn && input.validUntil && input.validUntil < input.checkedOn) return { ok: false, error: "Expiry date cannot be earlier than the checked date." }

  const raw: Record<keyof OperatorSchedule, string | number | null> = {
    departure: input.departure || null,
    arrival: input.arrival || null,
    durationMinutes: duration,
    boardAt: input.boardAt.trim() || null,
    exitAt: input.exitAt.trim() || null,
    fareNote: input.fareNote.trim() || null,
    operatorPolicy: input.operatorPolicy.trim() || null,
  }
  const hasFacts = Object.values(raw).some((value) => value !== null)
  const missingEvidence = fields.some((field) => {
    if (raw[field] === null) return false
    return (field === "fareNote" ? fareSource.url : source.url) === null
  })
  if (hasFacts && missingEvidence) {
    return { ok: false, error: "Entered timetable facts need an HTTPS source." }
  }
  if (input.status === "verified" && hasFacts && !input.checkedOn) {
    return { ok: false, error: "Verified timetable facts need a checked date." }
  }

  const schedule: OperatorSchedule = {
    departure: raw.departure as string | null,
    arrival: raw.arrival as string | null,
    durationMinutes: raw.durationMinutes as number | null,
    boardAt: raw.boardAt as string | null,
    exitAt: raw.exitAt as string | null,
    fareNote: raw.fareNote as string | null,
    operatorPolicy: raw.operatorPolicy as string | null,
  }
  const observedAt = input.checkedOn ? `${input.checkedOn}T12:00:00.000Z` : null
  const validUntil = input.validUntil ? `${input.validUntil}T12:00:00.000Z` : null
  const sourceName = input.sourceName.trim().slice(0, 240) || source.hostname
  const labels: Record<keyof OperatorSchedule, string> = {
    departure: "Scheduled departure",
    arrival: "Scheduled arrival",
    durationMinutes: "Scheduled duration",
    boardAt: "Boarding point",
    exitAt: "Exit stop",
    fareNote: "Fare note",
    operatorPolicy: "Operator rule",
  }
  const evidence = fields.map((field): Evidence => {
    const hasValue = schedule[field] !== null
    return {
      id: `operator-schedule:${makeId()}`,
      field: `transport.schedule.${field}`,
      sourceUrl: hasValue ? field === "fareNote" ? fareSource.url : source.url : null,
      sourceName: hasValue ? field === "fareNote" ? input.fareSourceName.trim().slice(0, 240) || fareSource.hostname : sourceName : null,
      observedAt: hasValue ? observedAt : null,
      validUntil: hasValue ? validUntil : null,
      status: hasValue ? input.status : "unknown",
      note: hasValue
        ? `${labels[field]} recorded from a static operator reference. This is not live service status.${input.validUntil ? ` Recheck after ${input.validUntil}.` : " Recheck before travel."}`
        : `${labels[field]} is unknown; no value was inferred.`,
    }
  })
  return { ok: true, schedule, evidence }
}

export function operatorScheduleInputFor(schedule: OperatorSchedule | undefined, evidence: Evidence[]): OperatorScheduleInput {
  const first = evidence.find((item) => item.field.startsWith("transport.schedule.") && item.sourceUrl)
  const fareEvidence = evidence.find((item) => item.field === "transport.schedule.fareNote")
  const statuses = evidence.filter((item) => item.field.startsWith("transport.schedule.") && item.status !== "unknown").map((item) => item.status)
  const status = statuses.length && statuses.every((value) => value === statuses[0]) ? statuses[0] : "unverified"
  return {
    departure: schedule?.departure ?? "",
    arrival: schedule?.arrival ?? "",
    durationMinutes: schedule?.durationMinutes === null || schedule?.durationMinutes === undefined ? "" : String(schedule.durationMinutes),
    boardAt: schedule?.boardAt ?? "",
    exitAt: schedule?.exitAt ?? "",
    fareNote: schedule?.fareNote ?? "",
    operatorPolicy: schedule?.operatorPolicy ?? "",
    status,
    sourceUrl: first?.sourceUrl ?? "",
    sourceName: first?.sourceName ?? "",
    fareSourceUrl: fareEvidence?.sourceUrl && fareEvidence.sourceUrl !== first?.sourceUrl ? fareEvidence.sourceUrl : "",
    fareSourceName: fareEvidence?.sourceUrl && fareEvidence.sourceUrl !== first?.sourceUrl ? fareEvidence.sourceName ?? "" : "",
    checkedOn: first?.observedAt?.slice(0, 10) ?? "",
    validUntil: first?.validUntil?.slice(0, 10) ?? "",
  }
}
