import { describe, expect, it } from "vitest"
import { preparePrivatePhoto } from "../src/domain/private-photo"

describe("private photo input validation", () => {
  it("rejects unsupported and oversized images before decoding", async () => {
    const unsupported = { type: "image/svg+xml", size: 100 } as File
    const oversized = { type: "image/jpeg", size: 12_000_001 } as File

    await expect(preparePrivatePhoto(unsupported, "", "creator")).rejects.toThrow("Choose a JPEG, PNG or WebP image")
    await expect(preparePrivatePhoto(oversized, "", "creator")).rejects.toThrow("smaller than 12 MB")
  })
})
