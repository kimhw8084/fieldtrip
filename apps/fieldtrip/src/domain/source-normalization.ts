type SourceRecord = Record<string, unknown>

const addressFieldPriority = [
  "address",
  "place_address",
  "venue_address",
  "full_address",
  "street_address",
  "road_address",
  "postal_address",
  "formatted_address",
  "address_text",
  "address_line_1",
  "address_line_2",
] as const

const localizedAddressFields = new Set([
  "주소",
  "도로명주소",
  "상세주소",
  "장소주소",
  "住所",
  "所在地",
  "所在地住所",
])

function normalizedFieldName(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/([a-z0-9])([A-Z])/gu, "$1_$2")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "_")
    .replace(/^_+|_+$/gu, "")
}

function addressFieldRank(value: string): number | null {
  const normalized = normalizedFieldName(value)
  if (localizedAddressFields.has(normalized)) return 0
  if (/^(?:주소|도로명주소|상세주소|장소주소|住所|所在地|所在地住所)_(?:ko|kr|ja|jp|en)(?:_[a-z0-9]{2,8})?$/u.test(normalized)) return 0
  for (const [rank, base] of addressFieldPriority.entries()) {
    if (normalized === base) return rank
    const localized = normalized.match(new RegExp(`^${base}_(?:[a-z]{2,3})(?:_[a-z0-9]{2,8})?$`, "u"))
    if (localized) return rank
  }
  return null
}

export function isSourceAddressField(value: string): boolean {
  return addressFieldRank(value) !== null
}

export interface SourceAddressRecord {
  field: string
  address: string
}

/** Returns the original field name and only an explicitly named scalar address. */
export function extractSourceAddressRecord(...sources: SourceRecord[]): SourceAddressRecord | null {
  for (const source of sources) {
    const candidates = Object.entries(source)
      .flatMap(([key, value]) => {
        const rank = addressFieldRank(key)
        if (rank === null || typeof value !== "string" || !value.trim()) return []
        return [{ rank, field: key, value: value.trim() }]
      })
      .sort((left, right) => left.rank - right.rank)
    const best = candidates[0]
    if (best) return { field: best.field, address: best.value.slice(0, 800) }
  }
  return null
}

/** Returns only the address text for consumers that do not need field provenance. */
export function extractSourceAddress(...sources: SourceRecord[]): string | null {
  return extractSourceAddressRecord(...sources)?.address ?? null
}
