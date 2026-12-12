export const transportModes = [
  "walk",
  "rail",
  "metro",
  "bus",
  "shuttle",
  "ropeway",
  "ferry",
  "flight",
  "bike",
  "drive",
  "taxi",
  "transfer",
  "unknown",
] as const

export type TransportMode = (typeof transportModes)[number]
export type EvidenceStatus =
  | "verified"
  | "planned"
  | "estimate"
  | "unverified"
  | "stale"
  | "conflict"
  | "unknown"
export type PlaceCoordinateKind =
  "venue_entrance" | "representative_point" | "facility_proxy"
export type Priority = "core" | "strong" | "optional" | "recovery"
export type ActivityStatus = "planned" | "done" | "skipped"
export type ActivityKind =
  "place" | "meal" | "rest" | "transport" | "logistics" | "event" | "other"

export interface Evidence {
  id: string
  field: string
  sourceUrl: string | null
  sourceName: string | null
  observedAt: string | null
  validUntil: string | null
  status: EvidenceStatus
  note: string
}

export interface Place {
  id: string
  name: string
  localName: string | null
  coordinate: [number, number] | null
  coordinateKind?: PlaceCoordinateKind | null
  address: string | null
  sourceUrl: string | null
  evidence: Evidence[]
  familyAccess: {
    stroller: string | null
    carrier: string | null
    elevator: string | null
    restroom: string | null
    feeding: string | null
    warming: string | null
    carSeat: string | null
    seatBelt: string | null
  }
  photoIds: string[]
  legacySource?: unknown
}

export interface Activity {
  id: string
  placeId: string | null
  title: string
  localTitle: string | null
  kind: ActivityKind
  priority: Priority
  priorityEvidenceStatus?: EvidenceStatus
  status: ActivityStatus
  targetStart: string | null
  targetEnd: string | null
  targetTimeText: string | null
  timeStatus: EvidenceStatus
  durationMinutes: number | null
  delayMinutes: number
  fixed: boolean
  fixedReason: string | null
  openingWindow: {
    opens: string | null
    closes: string | null
    status: EvidenceStatus
    validUntil?: string | null
  } | null
  dependencies: string[]
  evidenceIds?: string[]
  operationalNotes?: {
    action: string | null
    decision: string | null
    guideDecision: string | null
    onSite: string | null
    sourceLabel: string | null
  }
  segments?: Segment[]
  branchKind: "main" | "conditional" | "swap" | "bonus" | "recovery" | "choice"
  reason: string
  notes: string
  transport?: {
    mode: TransportMode
    fromPlaceId: string
    toPlaceId: string
    geometryQuality: GeometryQuality
    boardAt: string | null
    exitAt: string | null
    operatorPolicy: string | null
    sourceUrl: string | null
    sourceName: string | null
    navigationUrl: string | null
    departureOptions?: string[]
    arrivalOptions?: string[]
    boardingCutoffMinutes?: number | null
    serviceStatus?: EvidenceStatus
    operatorSchedule?: OperatorSchedule
  }
  legacySource?: unknown
}

export type SegmentKind =
  "ride" | "walk" | "wait" | "transfer" | "buffer" | "unknown"
export type GeometryQuality = "verified" | "reference" | "schematic" | "unknown"
export type GeometryReferenceModel =
  "pedestrian" | "auto" | "bicycle" | "multimodal" | "transit"

export interface TransitStop {
  id: string
  sequence: number
  name: string
  localName?: string | null
  englishName?: string | null
  koreanName?: string | null
  platform?: string | null
  coordinate: [number, number] | null
  coordinateQuality: "verified" | "reference" | "unknown"
  sourceUrl: string | null
  sourceName: string | null
  sourceRevision: string | null
  attribution: string | null
  license: string | null
}

export interface RouteRelationReference {
  id: string
  name: string
  ref: string | null
  operator: string
  routeType: string
  directionInItinerary: string
  orderedStops: string[]
  transitStops?: TransitStop[]
  /** Exact source-stop IDs bounding the portion of this route relation used by this segment. */
  journeyStopRange?: { fromStopId: string; toStopId: string }
  sourceUrl: string
}

export interface RouteWayReference {
  id: string
  version: number
  timestamp: string
  name: string
  routeType: string
  directionInItinerary: string
  orderedNodes: string[]
  sourceUrl: string
}

export interface OperatorSchedule {
  departure: string | null
  arrival: string | null
  durationMinutes: number | null
  boardAt: string | null
  exitAt: string | null
  fareNote: string | null
  operatorPolicy: string | null
}

export interface Segment {
  id: string
  kind: SegmentKind
  mode: TransportMode
  fromPlaceId?: string | null
  toPlaceId?: string | null
  departure: string | null
  arrival: string | null
  durationMinutes: number | null
  durationStatus: EvidenceStatus
  distanceKm: number | null
  geometry: [number, number][] | null
  geometryQuality: GeometryQuality
  geometryDirection?: "forward" | "unknown"
  geometrySourceUrl?: string | null
  geometrySourceName?: string | null
  geometrySourcePackageUrl?: string | null
  geometrySourceModel?: GeometryReferenceModel | null
  geometrySourceRevision?: string | null
  routeRelation?: RouteRelationReference | null
  routeWay?: RouteWayReference | null
  routeGuidanceSourceUrl?: string | null
  routeGuidanceSourceName?: string | null
  routeGuidanceObservedAt?: string | null
  routeGuidanceSourceRevision?: string | null
  transitStops?: TransitStop[]
  geometryDistanceKm?: number | null
  geometryDurationMinutes?: number | null
  geometryEndpointSnapMeters?: { from: number; to: number } | null
  boardAt: string | null
  exitAt: string | null
  operatorPolicy: string | null
  sourceUrl: string | null
  sourceName: string | null
  note: string
}

export interface RouteLeg {
  id: string
  fromActivityId: string
  toActivityId: string
  mode: TransportMode
  label: string
  segments: Segment[]
  geometryQuality: GeometryQuality
  branchKind: Activity["branchKind"]
  continuityGroup: string | null
  reconnectRequired: boolean
  legacySource?: unknown
}

export interface DayPlan {
  id: string
  date: string
  label: string
  startTime: string | null
  endTime: string | null
  protectedWindows: {
    start: string | null
    end: string | null
    kind: "nap" | "meal" | "rest"
    label: string
  }[]
  lastDeparture: {
    at: string | null
    source: EvidenceStatus
    label: string
  } | null
  activities: Activity[]
  legs: RouteLeg[]
}

export interface ScenarioEdit {
  id: string
  action:
    | "skip"
    | "restore"
    | "complete"
    | "move"
    | "replace"
    | "delay"
    | "reorder"
    | "evidence"
    | "fix"
  activityId: string
  before: unknown
  after: unknown
  at: string
  reason: string
}

export interface Scenario {
  id: string
  name: string
  conditionalPlanId?: string
  parentScenarioId: string | null
  createdAt: string
  immutable: boolean
  days: DayPlan[]
  edits: ScenarioEdit[]
}

export interface CostLine {
  id: string
  label: string
  amountMinor: number | null
  currency: string
  quantity: number
  category: "transport" | "ticket" | "stay" | "food" | "other"
  status: "paid" | "booked" | "planned" | "unknown"
  sourceUrl: string | null
  note: string
}

export interface Booking {
  id: string
  title: string
  kind: "flight" | "stay" | "transport" | "ticket" | "meal" | "other"
  status: "planned" | "reserved" | "confirmed" | "cancelled" | "unknown"
  startsAt: string | null
  endsAt: string | null
  provider: string | null
  sourceUrl?: string | null
  alternativeUrl?: string | null
  confirmationCode: string | null
  privateNotes: string
  costLineId: string | null
}

export interface FamilyProfile {
  adults: number | null
  infantAgeMonths: number | null
  policies: string[]
  warmRefuges: { place: string; sourceUrl: string | null; status: string }[]
  operatorQuestions: string[]
}

export interface TripPhoto {
  id: string
  dataUrl: string
  caption: string
  rights: "creator" | "permission"
  addedAt: string
}

export interface ConditionalPlan {
  id: string
  day: string | null
  trigger: string
  action: string
  preserve: string[]
  replacementPath: string | null
  sourceIds: string[]
}

export interface PreflightTask {
  when: string
  task: string
  detail: string
  sourceId: string | null
  status: string
}

export interface OpenItem {
  id: string
  detail: string
  status: string
}

export interface Trip {
  id: string
  name: string
  timezone: string
  locale: "en" | "ko"
  archived: boolean
  createdAt: string
  baseScenarioId: string
  activeScenarioId: string
  scenarios: Scenario[]
  places: Place[]
  photos?: TripPhoto[]
  bookings: Booking[]
  costs: CostLine[]
  evidence: Evidence[]
  familyProfile?: FamilyProfile
  planningConstraints?: string[]
  conditionalPlans?: ConditionalPlan[]
  preflightTasks?: PreflightTask[]
  openItems?: OpenItem[]
  legacySource?: {
    files: {
      file: string
      sha256: string
      payload: unknown
      mimeType?: string
    }[]
  }
  sourceBundles?: {
    id: string
    label: string
    sha256: string
    importedAt: string
    files: {
      file: string
      sha256: string
      payload: unknown
      mimeType?: string
    }[]
  }[]
}

export interface AppStore {
  schemaVersion: 1
  activeTripId: string
  trips: Trip[]
}

export interface ScheduleIssue {
  id: string
  activityId: string | null
  severity: "blocking" | "warning" | "unknown"
  code: string
  message: string
}

export interface ScheduledActivity {
  activity: Activity
  arrival: string | null
  departure: string | null
  dwellMinutes: number | null
  travelMinutes: number | null
  timingKnown: boolean
}

export interface DaySchedule {
  rows: ScheduledActivity[]
  issues: ScheduleIssue[]
}
