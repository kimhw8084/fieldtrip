import { parseCsvRecords, type CsvRecord } from "./csv-records"

export type HokkaidoExecutionReference = {
  kind: "booking-actions" | "route-checks" | "endpoint-candidates"
  rows: CsvRecord[]
}

const bookingActionColumns = ["slot_id", "date", "window", "target", "deadline", "source", "question_ja", "fallback", "cutoff", "state"]
const routeCheckColumns = ["day", "row", "activity", "planned_mode", "origin", "destination", "v1671_fact", "v1671_source", "v1671_scope", "v1671_geometry", "v1671_travel_date"]
const endpointColumns = ["id", "origin", "destination", "origin_lat", "origin_lon", "dest_lat", "dest_lon", "quality", "origin_source", "destination_source"]

export function parseHokkaidoExecutionReference(fileName: string, payload: unknown): HokkaidoExecutionReference | null {
  if (typeof payload !== "string") return null
  const normalizedName = fileName.toLocaleLowerCase()
  const kind = normalizedName.endsWith("booking_action71.csv")
    ? "booking-actions"
    : normalizedName.endsWith("route_query_queue71.csv")
      ? "route-checks"
      : normalizedName.endsWith("route_endpoints69.csv")
        ? "endpoint-candidates"
        : null
  if (!kind) return null

  try {
    const rows = parseCsvRecords(payload)
    const required = kind === "booking-actions" ? bookingActionColumns : kind === "route-checks" ? routeCheckColumns : endpointColumns
    if (!rows.length || required.some((column) => !(column in rows[0]))) return null
    return { kind, rows }
  } catch {
    return null
  }
}

export function executionRouteGeometryNote(rows: CsvRecord[]): "none" | "source-only" {
  const statuses = rows.map((row) => row.v1671_geometry?.trim().toLocaleLowerCase() ?? "")
  return statuses.length > 0 && statuses.every((status) => ["no", "none", "false", ""].includes(status))
    ? "none"
    : "source-only"
}
