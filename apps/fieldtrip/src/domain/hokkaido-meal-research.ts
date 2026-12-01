export interface HokkaidoMealMenuNote {
  item: string
  yen: number | null
  condition: string | null
  sourceUrl: string | null
}

export interface HokkaidoMealCandidate {
  id: string
  name: string
  status: string
  reviewStatus: string | null
  routeStatus: string | null
  signature: string | null
  family: string | null
  hours: string | null
  approach: string | null
  tradeoff: string | null
  note: string | null
  why: string | null
  mapUrl: string | null
  reviewUrl: string | null
  sourceUrls: string[]
  menuNotes: HokkaidoMealMenuNote[]
}

export interface HokkaidoMealSlot {
  id: string
  sourceRecordCount: number
  date: string | null
  time: string | null
  slot: string | null
  label: string
  area: string | null
  mealType: string | null
  gate: string | null
  blocked: { name: string; reason: string | null }[]
  candidates: HokkaidoMealCandidate[]
}

export interface HokkaidoMealResearch {
  slots: HokkaidoMealSlot[]
  sourceSlotCount: number
  candidateCount: number
  sourceLinkedCandidateCount: number
}

type Row = Record<string, unknown>

function row(value: unknown): Row | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : null
}

function text(value: unknown, max = 2000): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null
}

function safeHttps(value: unknown): string | null {
  if (typeof value !== "string") return null
  try {
    const url = new URL(value)
    return url.protocol === "https:" && !url.username && !url.password ? url.href.slice(0, 2048) : null
  } catch {
    return null
  }
}

function menuNotes(value: unknown): HokkaidoMealMenuNote[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  return value.slice(0, 30).flatMap((item): HokkaidoMealMenuNote[] => {
    const source = row(item)
    const name = text(source?.item, 300)
    if (!name) return []
    const yenValue = source?.yen
    const yen = typeof yenValue === "number" && Number.isFinite(yenValue) && yenValue >= 0 && yenValue <= 10_000_000 ? yenValue : null
    const condition = text(source?.condition, 500)
    const sourceUrl = safeHttps(source?.source)
    const key = `${name}\0${yen ?? ""}\0${condition ?? ""}\0${sourceUrl ?? ""}`
    if (seen.has(key)) return []
    seen.add(key)
    return [{ item: name, yen, condition, sourceUrl }]
  })
}

function parseCandidate(value: unknown, fallbackId: string): HokkaidoMealCandidate | null {
  const source = row(value)
  const name = text(source?.name, 300)
  if (!source || !name) return null
  const sourceUrls = Array.isArray(source.sources)
    ? [...new Set(source.sources.map(safeHttps).filter((url): url is string => url !== null))].slice(0, 20)
    : []
  const menus = [...new Map([...menuNotes(source.menus), ...menuNotes(source.menu_evidence)].map((menu) => [`${menu.item}\0${menu.yen ?? ""}\0${menu.condition ?? ""}\0${menu.sourceUrl ?? ""}`, menu])).values()].slice(0, 20)
  return {
    id: text(source.id, 160) ?? fallbackId,
    name,
    status: text(source.status, 120) ?? "UNKNOWN",
    reviewStatus: text(source.review_status, 500),
    routeStatus: text(source.route_status, 1000),
    signature: text(source.signature, 1000),
    family: text(source.family, 1500),
    hours: text(source.hours, 1500),
    approach: text(source.approach, 1500),
    tradeoff: text(source.tradeoff, 1500),
    note: text(source.note, 1500),
    why: text(source.why, 1000),
    mapUrl: safeHttps(source.map),
    reviewUrl: safeHttps(source.review_url),
    sourceUrls,
    menuNotes: menus,
  }
}

function parseBlocked(value: unknown): HokkaidoMealSlot["blocked"] {
  if (!Array.isArray(value)) return []
  return value.slice(0, 50).flatMap((item) => {
    if (typeof item === "string") {
      const name = text(item, 300)
      return name ? [{ name, reason: null }] : []
    }
    const source = row(item)
    const name = text(source?.name, 300)
    return name ? [{ name, reason: text(source?.reason, 600) }] : []
  })
}

function normalized(value: string | null) {
  return (value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase()
}

function mergeText(...values: Array<string | null>) {
  const seen = new Set<string>()
  return values.flatMap((value) => {
    const key = normalized(value)
    if (!value || !key || seen.has(key)) return []
    seen.add(key)
    return [value]
  }).join(" · ") || null
}

function candidateKey(candidate: HokkaidoMealCandidate) {
  return [candidate.name, candidate.status, candidate.signature, candidate.mapUrl].map(normalized).join("\0")
}

function mergeCandidate(existing: HokkaidoMealCandidate, incoming: HokkaidoMealCandidate): HokkaidoMealCandidate {
  const sourceUrls = [...new Set([
    ...existing.sourceUrls,
    ...incoming.sourceUrls,
    existing.reviewUrl,
    incoming.reviewUrl,
    existing.mapUrl,
    incoming.mapUrl,
  ].filter((url): url is string => url !== null))]
  const menus = [...new Map([...existing.menuNotes, ...incoming.menuNotes].map((menu) => [
    `${normalized(menu.item)}\0${menu.yen ?? ""}\0${normalized(menu.condition)}\0${menu.sourceUrl ?? ""}`,
    menu,
  ])).values()]
  return {
    ...existing,
    reviewStatus: mergeText(existing.reviewStatus, incoming.reviewStatus),
    routeStatus: mergeText(existing.routeStatus, incoming.routeStatus),
    family: mergeText(existing.family, incoming.family),
    hours: mergeText(existing.hours, incoming.hours),
    approach: mergeText(existing.approach, incoming.approach),
    tradeoff: mergeText(existing.tradeoff, incoming.tradeoff),
    note: mergeText(existing.note, incoming.note),
    why: mergeText(existing.why, incoming.why),
    reviewUrl: existing.reviewUrl ?? incoming.reviewUrl,
    sourceUrls,
    menuNotes: menus,
  }
}

function slotKey(slot: HokkaidoMealSlot) {
  if (!slot.date || !slot.time) return `unresolved\0${slot.id}`
  return [slot.date, slot.time, slot.label, slot.area, slot.mealType].map(normalized).join("\0")
}

function consolidateSlots(slots: HokkaidoMealSlot[]) {
  const groups = new Map<string, HokkaidoMealSlot>()
  for (const slot of slots) {
    const key = slotKey(slot)
    const existing = groups.get(key)
    if (!existing) {
      const candidates = new Map<string, HokkaidoMealCandidate>()
      for (const candidate of slot.candidates) {
        const candidateIdentity = candidateKey(candidate)
        const current = candidates.get(candidateIdentity)
        candidates.set(candidateIdentity, current ? mergeCandidate(current, candidate) : candidate)
      }
      groups.set(key, { ...slot, candidates: [...candidates.values()] })
      continue
    }
    existing.sourceRecordCount += slot.sourceRecordCount
    existing.gate = mergeText(existing.gate, slot.gate)
    const blocked = new Map(existing.blocked.map((item) => [`${normalized(item.name)}\0${normalized(item.reason)}`, item]))
    for (const item of slot.blocked) blocked.set(`${normalized(item.name)}\0${normalized(item.reason)}`, item)
    existing.blocked = [...blocked.values()]
    const candidates = new Map(existing.candidates.map((candidate) => [candidateKey(candidate), candidate]))
    for (const candidate of slot.candidates) {
      const candidateIdentity = candidateKey(candidate)
      const current = candidates.get(candidateIdentity)
      candidates.set(candidateIdentity, current ? mergeCandidate(current, candidate) : candidate)
    }
    existing.candidates = [...candidates.values()]
  }
  return [...groups.values()].map((slot, index) => ({
    ...slot,
    id: `${slot.date ?? "undated"}:${slot.time ?? "unscheduled"}:${index + 1}`,
  }))
}

/** Reads an attached meal-research source as reference only; it never promotes entries into the itinerary. */
export function parseHokkaidoMealResearch(value: unknown): HokkaidoMealResearch | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) return null
  const slots = value.slice(0, 100).flatMap((item, slotIndex): HokkaidoMealSlot[] => {
    const source = row(item)
    if (!source) return []
    const candidates = Array.isArray(source.candidates)
      ? source.candidates.slice(0, 50).flatMap((candidate, candidateIndex) => {
        const parsed = parseCandidate(candidate, `${slotIndex + 1}:${candidateIndex + 1}`)
        if (!parsed) return []
        return [parsed]
      })
      : []
    const dateText = text(source.date, 10)
    const parsedDate = dateText && /^\d{4}-\d{2}-\d{2}$/.test(dateText) ? new Date(`${dateText}T12:00:00Z`) : null
    const date = parsedDate && !Number.isNaN(parsedDate.getTime()) && parsedDate.toISOString().slice(0, 10) === dateText ? dateText : null
    const slot = text(source.slot, 80)
    return [{
      id: `${date ?? "undated"}:${slot ?? slotIndex + 1}`,
      sourceRecordCount: 1,
      date,
      time: text(source.time, 100),
      slot,
      label: text(source.label, 300) ?? `Research slot ${slotIndex + 1}`,
      area: text(source.area, 300),
      mealType: text(source.meal_type, 80),
      gate: text(source.gate, 2000),
      blocked: parseBlocked(source.blocked),
      candidates,
    }]
  })
  if (!slots.length) return null
  const compactSlots = consolidateSlots(slots)
  const candidates = compactSlots.flatMap((slot) => slot.candidates)
  return {
    slots: compactSlots,
    sourceSlotCount: slots.length,
    candidateCount: candidates.length,
    sourceLinkedCandidateCount: candidates.filter((candidate) => candidate.sourceUrls.length || candidate.reviewUrl || candidate.menuNotes.some((menu) => menu.sourceUrl)).length,
  }
}
