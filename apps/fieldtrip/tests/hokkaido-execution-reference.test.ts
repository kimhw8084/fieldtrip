import { describe, expect, it } from "vitest"
import { executionRouteGeometryNote, parseHokkaidoExecutionReference } from "../src/domain/hokkaido-execution-reference"

const bookingActions = [
  "slot_id,date,window,target,deadline,source,question_ja,fallback,cutoff,state",
  'action-1,2031-06-02,10:00,Sample booking,2031-05-01,source-1,Operator confirmation,Sample fallback,60,NOT_SENT_NOT_CONFIRMED',
].join("\n")

const routeChecks = [
  "day,row,activity,planned_mode,origin,destination,v1671_fact,v1671_source,v1671_scope,v1671_geometry,v1671_travel_date",
  "1,1,Sample ride,rail,Station A,Station B,Unknown duration,source-1,Reference only,NO,",
].join("\n")

describe("execution release reference preview", () => {
  it("parses booking action rows without changing their source status", () => {
    const preview = parseHokkaidoExecutionReference("bundle.zip / booking_action71.csv", bookingActions)
    expect(preview).toMatchObject({ kind: "booking-actions", rows: [{ target: "Sample booking", state: "NOT_SENT_NOT_CONFIRMED" }] })
  })

  it("keeps route checks source-only and identifies an all-no-geometry source", () => {
    const preview = parseHokkaidoExecutionReference("bundle.zip / route_query_queue71.csv", routeChecks)
    expect(preview).toMatchObject({ kind: "route-checks", rows: [{ v1671_geometry: "NO", v1671_travel_date: "" }] })
    expect(executionRouteGeometryNote(preview!.rows)).toBe("none")
  })

  it("does not guess an interpretation for unsupported or incomplete files", () => {
    expect(parseHokkaidoExecutionReference("other.csv", bookingActions)).toBeNull()
    expect(parseHokkaidoExecutionReference("booking_action71.csv", "target,state\nA,UNKNOWN")).toBeNull()
  })

  it("keeps mixed geometry indicators as unverified source text", () => {
    const preview = parseHokkaidoExecutionReference("route_query_queue71.csv", routeChecks.replace("NO", "candidate"))
    expect(executionRouteGeometryNote(preview!.rows)).toBe("source-only")
  })
})
