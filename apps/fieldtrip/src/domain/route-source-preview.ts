type Row = Record<string, unknown>

export type RouteSourceRow = {
  title: string
  timeLabel: string
  origin: string
  destination: string
  modeLabel: string
  travelModeLabel: string
  plan: string
  budget: string
  notes: string
  directionsUrl: string | null
  sourceUrl: string | null
}

export type RouteSourcePreviewData = {
  rows: RouteSourceRow[]
  includesGeometry: boolean
  includesSourceDate: boolean
}

function record(value: unknown): Row | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Row)
    : null
}

function text(value: unknown, maximum = 2400): string {
  return typeof value === "string" ? value.trim().slice(0, maximum) : ""
}

function secureUrl(value: unknown): string | null {
  const source = text(value, 2048)
  if (!source) return null
  try {
    const url = new URL(source)
    const credentialParameter =
      /(?:^|[?&#])(?:api[_-]?key|key|access[_-]?token|token|client[_-]?secret|secret|signature|credential|authorization)=/i
    return url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !credentialParameter.test(source)
      ? url.href
      : null
  } catch {
    return null
  }
}

function hasSourceDate(row: Row): boolean {
  const dateFields = new Set([
    "sourcedate",
    "sourcecheckedat",
    "sourceupdatedat",
    "checkedon",
    "checkedat",
    "updatedon",
    "updatedat",
    "lastchecked",
    "lastupdated",
    "validuntil",
    "validto",
    "asof",
    "verifiedat",
    "fetchedat",
  ])
  return Object.entries(row).some(([key, value]) => {
    if (!dateFields.has(key.replace(/[^a-z]/gi, "").toLowerCase())) return false
    return (
      (typeof value === "string" && Boolean(text(value, 100))) ||
      (typeof value === "number" && Number.isFinite(value))
    )
  })
}

/**
 * Reads the plain-text route rows emitted by the Hokkaido field-book builder.
 * It deliberately returns display fields only and never promotes anything
 * into the plan or map.
 */
export function parseRouteSourcePreview(
  value: unknown
): RouteSourcePreviewData | null {
  const root = record(value)
  const rawRows = Array.isArray(value)
    ? value
    : root && Array.isArray(root.routes)
      ? root.routes
      : null
  if (!rawRows?.length) return null

  const rows = rawRows.map(record)
  if (
    rows.some((item) => !item || !text(item.origin) || !text(item.destination))
  )
    return null
  if (
    !rows.some(
      (item) =>
        item && ("travelmode" in item || "embed" in item || "official" in item)
    )
  )
    return null

  const sourceRows = rows as Row[]
  const includesGeometry = sourceRows.some((item) =>
    [
      "geometry",
      "coordinates",
      "polyline",
      "encoded_polyline",
      "encodedPolyline",
      "shape",
      "shape_points",
    ].some((key) => item[key] !== undefined && item[key] !== null)
  )
  const includesSourceDate = sourceRows.some(hasSourceDate)

  return {
    rows: sourceRows.map((item) => ({
      title: text(item.title, 500),
      timeLabel: text(item.t, 160),
      origin: text(item.origin, 500),
      destination: text(item.destination, 500),
      modeLabel: text(item.mode, 160),
      travelModeLabel: text(item.travelmode, 160),
      plan: text(item.plan),
      budget: text(item.budget, 1000),
      notes: text(item.notes),
      directionsUrl: secureUrl(item.url),
      sourceUrl: secureUrl(item.official),
    })),
    includesGeometry,
    includesSourceDate,
  }
}
