import { describe, expect, it } from "vitest"
import { extractSourceAddress, isSourceAddressField } from "../src/domain/source-normalization"

describe("source address normalization", () => {
  it("recognizes explicit Korean and Japanese address fields", () => {
    expect(isSourceAddressField("도로명주소")).toBe(true)
    expect(isSourceAddressField("주소_ko_kr")).toBe(true)
    expect(isSourceAddressField("住所_ja_jp")).toBe(true)
    expect(isSourceAddressField("所在地")).toBe(true)
    expect(isSourceAddressField("name_ja")).toBe(false)
  })

  it("copies only a scalar, explicitly named localized address", () => {
    expect(extractSourceAddress({ 도로명주소: "1 Example Street" })).toBe("1 Example Street")
    expect(extractSourceAddress({ 住所_ja_jp: "1 Example Street, Sapporo" })).toBe("1 Example Street, Sapporo")
    expect(extractSourceAddress({ aliases: ["1 Example Street"] })).toBeNull()
    expect(extractSourceAddress({ 住所: ["1 Example Street"] })).toBeNull()
  })
})
