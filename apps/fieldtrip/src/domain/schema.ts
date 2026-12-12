import { z } from "zod"

const time = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
  .nullable()
const coordinate = z.tuple([
  z.number().min(-180).max(180),
  z.number().min(-90).max(90),
])
const transitStop = z.object({
  id: z.string().min(1).max(160),
  sequence: z.number().int().min(1).max(200),
  name: z.string().min(1).max(500),
  localName: z.string().max(500).nullable().optional(),
  englishName: z.string().max(500).nullable().optional(),
  koreanName: z.string().max(500).nullable().optional(),
  platform: z.string().max(100).nullable().optional(),
  coordinate: coordinate.nullable(),
  coordinateQuality: z.enum(["verified", "reference", "unknown"]),
  sourceUrl: z.string().url().max(2048).nullable(),
  sourceName: z.string().max(240).nullable(),
  sourceRevision: z.string().max(512).nullable(),
  attribution: z.string().max(1000).nullable(),
  license: z.string().max(240).nullable(),
}).strict()

const evidence = z.object({
  id: z.string().min(1).max(160),
  field: z.string().min(1).max(160),
  sourceUrl: z.string().url().max(2048).nullable(),
  sourceName: z.string().max(240).nullable(),
  observedAt: z.string().datetime().nullable(),
  validUntil: z.string().datetime().nullable(),
  status: z.enum([
    "verified",
    "planned",
    "estimate",
    "unverified",
    "stale",
    "conflict",
    "unknown",
  ]),
  note: z.string().max(5000),
})

const place = z.object({
  id: z.string().min(1).max(160),
  name: z.string().min(1).max(500),
  localName: z.string().max(500).nullable(),
  coordinate: coordinate.nullable(),
  coordinateKind: z
    .enum(["venue_entrance", "representative_point", "facility_proxy"])
    .nullable()
    .optional(),
  address: z.string().max(1000).nullable(),
  sourceUrl: z.string().url().max(2048).nullable(),
  evidence: z.array(evidence).max(200),
  familyAccess: z.object({
    stroller: z.string().max(1000).nullable(),
    carrier: z.string().max(1000).nullable(),
    elevator: z.string().max(1000).nullable(),
    restroom: z.string().max(1000).nullable(),
    feeding: z.string().max(1000).nullable(),
    warming: z.string().max(1000).nullable(),
    carSeat: z.string().max(1000).nullable(),
    seatBelt: z.string().max(1000).nullable(),
  }),
  photoIds: z.array(z.string().max(160)).max(100),
  legacySource: z.unknown().optional(),
})

const segment = z.object({
  id: z.string().min(1).max(160),
  kind: z.enum(["ride", "walk", "wait", "transfer", "buffer", "unknown"]),
  mode: z.enum([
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
  ]),
  fromPlaceId: z.string().max(160).nullable().optional(),
  toPlaceId: z.string().max(160).nullable().optional(),
  departure: time,
  arrival: time,
  durationMinutes: z.number().min(0).max(2880).nullable(),
  durationStatus: z.enum([
    "verified",
    "planned",
    "estimate",
    "unverified",
    "stale",
    "conflict",
    "unknown",
  ]),
  distanceKm: z.number().min(0).max(100000).nullable(),
  geometry: z.array(coordinate).max(100000).nullable(),
  geometryQuality: z.enum(["verified", "reference", "schematic", "unknown"]),
  geometryDirection: z.enum(["forward", "unknown"]).optional(),
  geometrySourceUrl: z.string().url().max(2048).nullable().optional(),
  geometrySourceName: z.string().max(240).nullable().optional(),
  geometrySourcePackageUrl: z.string().url().max(2048).nullable().optional(),
  geometrySourceModel: z
    .enum(["pedestrian", "auto", "bicycle", "multimodal", "transit"])
    .nullable()
    .optional(),
  geometrySourceRevision: z.string().max(512).nullable().optional(),
  routeRelation: z
    .object({
      id: z.string().max(160),
      name: z.string().max(500),
      ref: z.string().max(120).nullable(),
      operator: z.string().max(500),
      routeType: z.string().max(80),
      directionInItinerary: z.string().max(120),
      orderedStops: z.array(z.string().max(200)).max(200),
      transitStops: z.array(transitStop).max(200).optional(),
      journeyStopRange: z.object({
        fromStopId: z.string().min(1).max(160),
        toStopId: z.string().min(1).max(160),
      }).strict().optional(),
      sourceUrl: z.string().url().max(2048),
    })
    .strict()
    .superRefine((relation, context) => {
      if (!relation.journeyStopRange || !relation.transitStops) return
      for (const [side, stopId] of Object.entries(relation.journeyStopRange)) {
        if (!relation.transitStops.some((stop) => stop.id === stopId)) {
          context.addIssue({
            code: "custom",
            path: ["journeyStopRange", side],
            message: "Journey stop range must reference stops in the sourced route relation.",
          })
        }
      }
      if (relation.journeyStopRange.fromStopId === relation.journeyStopRange.toStopId) {
        context.addIssue({
          code: "custom",
          path: ["journeyStopRange"],
          message: "Journey stop range requires distinct boarding and exit stops.",
        })
      }
    })
    .nullable()
    .optional(),
  transitStops: z.array(transitStop).max(200).optional(),
  routeWay: z
    .object({
      id: z.string().max(160),
      version: z.number().int().min(1),
      timestamp: z.string().max(40),
      name: z.string().max(500),
      routeType: z.string().max(80),
      directionInItinerary: z.string().max(120),
      orderedNodes: z.array(z.string().max(32)).min(2).max(200),
      sourceUrl: z.string().url().max(2048),
    })
    .strict()
    .nullable()
    .optional(),
  routeGuidanceSourceUrl: z.string().url().max(2048).nullable().optional(),
  routeGuidanceSourceName: z.string().max(240).nullable().optional(),
  routeGuidanceObservedAt: z.string().max(40).nullable().optional(),
  routeGuidanceSourceRevision: z.string().max(512).nullable().optional(),
  geometryDistanceKm: z.number().min(0).max(100000).nullable().optional(),
  geometryDurationMinutes: z.number().min(0).max(2880).nullable().optional(),
  geometryEndpointSnapMeters: z
    .object({
      from: z.number().min(0).max(120),
      to: z.number().min(0).max(120),
    })
    .nullable()
    .optional(),
  boardAt: z.string().max(1000).nullable(),
  exitAt: z.string().max(1000).nullable(),
  operatorPolicy: z.string().max(3000).nullable(),
  sourceUrl: z.string().url().max(2048).nullable(),
  sourceName: z.string().max(240).nullable(),
  note: z.string().max(5000),
})

const activity = z.object({
  id: z.string().min(1).max(160),
  placeId: z.string().max(160).nullable(),
  title: z.string().min(1).max(500),
  localTitle: z.string().max(500).nullable(),
  kind: z.enum([
    "place",
    "meal",
    "rest",
    "transport",
    "logistics",
    "event",
    "other",
  ]),
  priority: z.enum(["core", "strong", "optional", "recovery"]),
  priorityEvidenceStatus: z
    .enum([
      "verified",
      "planned",
      "estimate",
      "unverified",
      "stale",
      "conflict",
      "unknown",
    ])
    .optional(),
  status: z.enum(["planned", "done", "skipped"]),
  targetStart: time,
  targetEnd: time,
  targetTimeText: z.string().max(3000).nullable(),
  timeStatus: z.enum([
    "verified",
    "planned",
    "estimate",
    "unverified",
    "stale",
    "conflict",
    "unknown",
  ]),
  durationMinutes: z.number().min(0).max(1440).nullable(),
  delayMinutes: z.number().int().min(0).max(1440),
  fixed: z.boolean(),
  fixedReason: z.string().max(1000).nullable(),
  openingWindow: z
    .object({
      opens: time,
      closes: time,
      status: z.enum([
        "verified",
        "planned",
        "estimate",
        "unverified",
        "stale",
        "conflict",
        "unknown",
      ]),
      validUntil: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .nullable()
        .optional(),
    })
    .nullable(),
  dependencies: z.array(z.string().max(160)).max(200),
  evidenceIds: z.array(z.string().max(160)).max(200).optional(),
  operationalNotes: z
    .object({
      action: z.string().max(5000).nullable(),
      decision: z.string().max(5000).nullable(),
      guideDecision: z.string().max(5000).nullable(),
      onSite: z.string().max(5000).nullable(),
      sourceLabel: z.string().max(240).nullable(),
    })
    .optional(),
  segments: z.array(segment).max(100).optional(),
  branchKind: z.enum([
    "main",
    "conditional",
    "swap",
    "bonus",
    "recovery",
    "choice",
  ]),
  reason: z.string().max(5000),
  notes: z.string().max(10000),
  transport: z
    .object({
      mode: z.enum([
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
      ]),
      fromPlaceId: z.string().max(160),
      toPlaceId: z.string().max(160),
      geometryQuality: z.enum([
        "verified",
        "reference",
        "schematic",
        "unknown",
      ]),
      boardAt: z.string().max(1000).nullable(),
      exitAt: z.string().max(1000).nullable(),
      operatorPolicy: z.string().max(3000).nullable(),
      sourceUrl: z.string().url().max(2048).nullable(),
      sourceName: z.string().max(240).nullable(),
      navigationUrl: z.string().url().max(2048).nullable(),
      departureOptions: z.array(z.string().max(160)).max(100).optional(),
      arrivalOptions: z.array(z.string().max(160)).max(100).optional(),
      boardingCutoffMinutes: z
        .number()
        .int()
        .min(0)
        .max(1440)
        .nullable()
        .optional(),
      serviceStatus: z
        .enum([
          "verified",
          "planned",
          "estimate",
          "unverified",
          "stale",
          "conflict",
          "unknown",
        ])
        .optional(),
      operatorSchedule: z
        .object({
          departure: time,
          arrival: time,
          durationMinutes: z.number().int().min(0).max(2880).nullable(),
          boardAt: z.string().max(1000).nullable(),
          exitAt: z.string().max(1000).nullable(),
          fareNote: z.string().max(1000).nullable(),
          operatorPolicy: z.string().max(3000).nullable(),
        })
        .optional(),
    })
    .optional(),
  planningConstraints: z.array(z.string().max(3000)).max(300).optional(),
  legacySource: z.unknown().optional(),
})

const leg = z.object({
  id: z.string().min(1).max(160),
  fromActivityId: z.string().min(1).max(160),
  toActivityId: z.string().min(1).max(160),
  mode: segment.shape.mode,
  label: z.string().max(1000),
  segments: z.array(segment).max(100),
  geometryQuality: z.enum(["verified", "reference", "schematic", "unknown"]),
  branchKind: activity.shape.branchKind,
  continuityGroup: z.string().max(160).nullable(),
  reconnectRequired: z.boolean(),
  legacySource: z.unknown().optional(),
})

const day = z.object({
  id: z.string().min(1).max(160),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  label: z.string().max(240),
  startTime: time,
  endTime: time,
  protectedWindows: z
    .array(
      z.object({
        start: time,
        end: time,
        kind: z.enum(["nap", "meal", "rest"]),
        label: z.string().max(240),
      })
    )
    .max(100),
  lastDeparture: z
    .object({
      at: time,
      source: z.enum([
        "verified",
        "planned",
        "estimate",
        "unverified",
        "stale",
        "conflict",
        "unknown",
      ]),
      label: z.string().max(500),
    })
    .nullable(),
  activities: z.array(activity).max(500),
  legs: z.array(leg).max(1000),
})

const scenario = z.object({
  id: z.string().min(1).max(160),
  name: z.string().min(1).max(240),
  conditionalPlanId: z.string().min(1).max(160).optional(),
  parentScenarioId: z.string().max(160).nullable(),
  createdAt: z.string().datetime(),
  immutable: z.boolean(),
  days: z.array(day).max(90),
  edits: z
    .array(
      z.object({
        id: z.string().min(1).max(160),
        action: z.enum([
          "skip",
          "restore",
          "complete",
          "move",
          "replace",
          "delay",
          "reorder",
          "evidence",
          "fix",
        ]),
        activityId: z.string().min(1).max(160),
        before: z.unknown(),
        after: z.unknown(),
        at: z.string().datetime(),
        reason: z.string().max(2000),
      })
    )
    .max(5000),
})

const cost = z.object({
  id: z.string().min(1).max(160),
  label: z.string().min(1).max(500),
  amountMinor: z.number().int().min(0).max(1_000_000_000).nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  quantity: z.number().positive().max(100000),
  category: z.enum(["transport", "ticket", "stay", "food", "other"]),
  status: z.enum(["paid", "booked", "planned", "unknown"]),
  sourceUrl: z.string().url().max(2048).nullable(),
  note: z.string().max(5000),
})

const booking = z.object({
  id: z.string().min(1).max(160),
  title: z.string().min(1).max(500),
  kind: z.enum(["flight", "stay", "transport", "ticket", "meal", "other"]),
  status: z.enum(["planned", "reserved", "confirmed", "cancelled", "unknown"]),
  startsAt: z.string().datetime().nullable(),
  endsAt: z.string().datetime().nullable(),
  provider: z.string().max(240).nullable(),
  sourceUrl: z.string().url().max(2048).nullable().optional(),
  alternativeUrl: z.string().url().max(2048).nullable().optional(),
  confirmationCode: z.string().max(1000).nullable(),
  privateNotes: z.string().max(10000),
  costLineId: z.string().max(160).nullable(),
})

const tripPhoto = z.object({
  id: z.string().regex(/^user-photo:[a-zA-Z0-9-]{1,120}$/),
  dataUrl: z
    .string()
    .max(1_100_000)
    .regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/),
  caption: z.string().max(300),
  rights: z.enum(["creator", "permission"]),
  addedAt: z.string().datetime(),
})

const trip = z.object({
  id: z.string().min(1).max(160),
  name: z.string().min(1).max(240),
  timezone: z.string().min(1).max(120),
  locale: z.enum(["en", "ko"]),
  archived: z.boolean(),
  createdAt: z.string().datetime(),
  baseScenarioId: z.string().min(1).max(160),
  activeScenarioId: z.string().min(1).max(160),
  scenarios: z.array(scenario).min(1).max(100),
  places: z.array(place).max(10000),
  photos: z.array(tripPhoto).max(8).optional(),
  bookings: z.array(booking).max(10000),
  costs: z.array(cost).max(10000),
  evidence: z.array(evidence).max(10000),
  familyProfile: z
    .object({
      adults: z.number().int().min(0).nullable(),
      infantAgeMonths: z.number().int().min(0).nullable(),
      policies: z.array(z.string().max(3000)).max(200),
      warmRefuges: z
        .array(
          z.object({
            place: z.string().max(500),
            sourceUrl: z.string().url().max(2048).nullable(),
            status: z.string().max(160),
          })
        )
        .max(500),
      operatorQuestions: z.array(z.string().max(3000)).max(200),
    })
    .optional(),
  conditionalPlans: z
    .array(
      z.object({
        id: z.string().min(1).max(160),
        day: z.string().max(40).nullable(),
        trigger: z.string().max(3000),
        action: z.string().max(5000),
        preserve: z.array(z.string().max(1000)).max(100),
        replacementPath: z.string().max(5000).nullable(),
        sourceIds: z.array(z.string().max(160)).max(200),
      })
    )
    .max(1000)
    .optional(),
  preflightTasks: z
    .array(
      z.object({
        when: z.string().max(160),
        task: z.string().max(1000),
        detail: z.string().max(5000),
        sourceId: z.string().max(160).nullable(),
        status: z.string().max(160),
      })
    )
    .max(1000)
    .optional(),
  openItems: z
    .array(
      z.object({
        id: z.string().max(160),
        detail: z.string().max(5000),
        status: z.string().max(160),
      })
    )
    .max(1000)
    .optional(),
  legacySource: z
    .object({
      files: z
        .array(
          z.object({
            file: z.string().max(500),
            sha256: z.string().regex(/^[a-f0-9]{64}$/),
            payload: z.unknown(),
            mimeType: z.string().max(160).optional(),
          })
        )
        .max(100),
    })
    .optional(),
  sourceBundles: z
    .array(
      z.object({
        id: z.string().min(1).max(160),
        label: z.string().min(1).max(240),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        importedAt: z.string().datetime(),
        files: z
          .array(
            z.object({
              file: z.string().max(500),
              sha256: z.string().regex(/^[a-f0-9]{64}$/),
              payload: z.unknown(),
              mimeType: z.string().max(160).optional(),
            })
          )
          .min(1)
          .max(100),
      })
    )
    .max(5)
    .optional(),
})

export const appStoreSchema = z
  .object({
    schemaVersion: z.literal(1),
    activeTripId: z.string().min(1).max(160),
    trips: z.array(trip).min(1).max(50),
  })
  .superRefine((store, ctx) => {
    let totalPrivatePhotoChars = 0
    if (!store.trips.some((item) => item.id === store.activeTripId)) {
      ctx.addIssue({
        code: "custom",
        message: "Active trip does not exist.",
        path: ["activeTripId"],
      })
    }
    for (const [tripIndex, item] of store.trips.entries()) {
      if (
        !item.scenarios.some(
          (scenarioItem) =>
            scenarioItem.id === item.baseScenarioId && scenarioItem.immutable
        )
      ) {
        ctx.addIssue({
          code: "custom",
          message: "Trip baseline is missing or mutable.",
          path: ["trips", tripIndex, "baseScenarioId"],
        })
      }
      if (
        !item.scenarios.some(
          (scenarioItem) => scenarioItem.id === item.activeScenarioId
        )
      ) {
        ctx.addIssue({
          code: "custom",
          message: "Active scenario does not exist.",
          path: ["trips", tripIndex, "activeScenarioId"],
        })
      }
      const tripPhotos = item.photos ?? []
      totalPrivatePhotoChars += tripPhotos.reduce(
        (total, photo) => total + photo.dataUrl.length,
        0
      )
      if (
        tripPhotos.reduce((total, photo) => total + photo.dataUrl.length, 0) >
        6_000_000
      ) {
        ctx.addIssue({
          code: "custom",
          message: "Private trip photos exceed the backup size limit.",
          path: ["trips", tripIndex, "photos"],
        })
      }
      const photoIds = new Set<string>()
      const linkedPhotoIds = new Set(
        item.places.flatMap((placeItem) => placeItem.photoIds)
      )
      for (const [photoIndex, photoItem] of tripPhotos.entries()) {
        if (photoIds.has(photoItem.id))
          ctx.addIssue({
            code: "custom",
            message: "Private photo IDs must be unique.",
            path: ["trips", tripIndex, "photos", photoIndex, "id"],
          })
        if (!linkedPhotoIds.has(photoItem.id))
          ctx.addIssue({
            code: "custom",
            message: "Every private photo must be linked to a place.",
            path: ["trips", tripIndex, "photos", photoIndex, "id"],
          })
        photoIds.add(photoItem.id)
      }
      for (const [placeIndex, placeItem] of item.places.entries()) {
        for (const [field, value] of Object.entries(placeItem.familyAccess)) {
          const evidenceField = `familyAccess.${field}`
          const facts = placeItem.evidence.filter(
            (fact) => fact.field === evidenceField
          )
          if (value && facts.length === 0)
            ctx.addIssue({
              code: "custom",
              message:
                "A family access fact requires field-specific evidence status.",
              path: [
                "trips",
                tripIndex,
                "places",
                placeIndex,
                "familyAccess",
                field,
              ],
            })
          const verifiedFacts = facts.filter(
            (fact) => fact.status === "verified"
          )
          if (
            verifiedFacts.length > 0 &&
            (!value ||
              verifiedFacts.some(
                (fact) =>
                  !fact.sourceUrl?.toLowerCase().startsWith("https://") ||
                  !fact.observedAt
              ))
          )
            ctx.addIssue({
              code: "custom",
              message:
                "Verified family access requires a matching value, HTTPS evidence and a checked timestamp.",
              path: ["trips", tripIndex, "places", placeIndex, "evidence"],
            })
        }
      }
      const verifiedOpeningEvidence = new Map(
        item.evidence
          .filter(
            (fact) =>
              fact.field === "opening_hours" &&
              fact.status === "verified" &&
              fact.sourceUrl?.toLowerCase().startsWith("https://") &&
              fact.observedAt
          )
          .map((fact) => [fact.id, fact])
      )
      for (const [scenarioIndex, scenarioItem] of item.scenarios.entries()) {
        for (const [dayIndex, dayItem] of scenarioItem.days.entries()) {
          for (const [
            activityIndex,
            activityItem,
          ] of dayItem.activities.entries()) {
            if (activityItem.openingWindow?.status !== "verified") continue
            const linked = activityItem.evidenceIds?.some((evidenceId) =>
              verifiedOpeningEvidence.has(evidenceId)
            )
            if (!linked)
              ctx.addIssue({
                code: "custom",
                message:
                  "Verified opening hours require linked HTTPS evidence and a checked timestamp.",
                path: [
                  "trips",
                  tripIndex,
                  "scenarios",
                  scenarioIndex,
                  "days",
                  dayIndex,
                  "activities",
                  activityIndex,
                  "evidenceIds",
                ],
              })
          }
        }
      }
    }
    if (totalPrivatePhotoChars > 6_000_000) {
      ctx.addIssue({
        code: "custom",
        message: "Private trip photos exceed the total backup size limit.",
        path: ["trips"],
      })
    }
  })

export type ValidatedAppStore = z.infer<typeof appStoreSchema>
