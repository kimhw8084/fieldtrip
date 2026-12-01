import { describe, expect, it } from "vitest"
import { sha256Blob } from "../src/lib/hash"

describe("incremental file SHA-256", () => {
  it("matches the standard SHA-256 vector and reports progress", async () => {
    const progress: number[] = []
    const result = await sha256Blob(new Blob(["abc"]), (percent) => progress.push(percent))
    expect(result).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    expect(progress).toEqual([100])
  })

  it("hashes files across multiple chunk boundaries", async () => {
    const data = new Uint8Array(4 * 1024 * 1024 + 17).fill(42)
    const [actual, expected] = await Promise.all([
      sha256Blob(new Blob([data])),
      crypto.subtle.digest("SHA-256", data).then((digest) => Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")),
    ])
    expect(actual).toBe(expected)
  })
})
