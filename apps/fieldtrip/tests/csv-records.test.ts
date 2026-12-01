import { describe, expect, it } from "vitest"
import { parseCsvRecords } from "../src/domain/csv-records"

describe("bounded CSV source preview parsing", () => {
  it("handles BOM headers, CRLF rows, quoted commas, escaped quotes and embedded newlines", () => {
    expect(parseCsvRecords('\uFEFFname,note\r\n"Station, north","Line 1\r\nLine ""2"""\r\n')).toEqual([
      { name: "Station, north", note: 'Line 1\r\nLine "2"' },
    ])
  })

  it("pads omitted trailing cells and ignores empty trailing rows", () => {
    expect(parseCsvRecords("first,second\na,\nb\n\n")).toEqual([
      { first: "a", second: "" },
      { first: "b", second: "" },
    ])
  })

  it.each([
    ["unterminated quotes", 'a\n"open'],
    ["text after a quoted field", 'a,b\n"value"tail,x'],
    ["duplicate headers", "a,a\n1,2"],
    ["unnamed headers", "a,\n1,2"],
    ["too many cells", "a,b\n1,2,3"],
  ])("rejects malformed CSV with %s", (_label, source) => {
    expect(() => parseCsvRecords(source)).toThrow(/CSV source/)
  })

  it("rejects oversized raw sources", () => {
    expect(() => parseCsvRecords("x".repeat(5_000_001))).toThrow(/preview limit/)
  })
})
