import { describe, expect, it } from "vitest"
import { decryptPrivateBackup, encryptPrivateBackup, isEncryptedBackup } from "../src/domain/private-backup"

const passphrase = "winter-train-and-snow"

async function createLegacyV1Envelope(plaintext: string): Promise<string> {
  const encoder = new TextEncoder()
  const salt = Uint8Array.from({ length: 16 }, (_, index) => index + 1)
  const iv = Uint8Array.from({ length: 12 }, (_, index) => index + 21)
  const passwordKey = await crypto.subtle.importKey("raw", encoder.encode(passphrase), "PBKDF2", false, ["deriveKey"])
  const aesKey = await crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: 600_000 },
    passwordKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"],
  )
  const additionalData = encoder.encode("fieldtrip-encrypted-backup:v1:PBKDF2-SHA-256:600000:AES-256-GCM")
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData, tagLength: 128 }, aesKey, encoder.encode(plaintext)))
  const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
  return JSON.stringify({
    format: "fieldtrip-encrypted-backup", version: 1, kdf: "PBKDF2-SHA-256", iterations: 600_000,
    cipher: "AES-256-GCM", salt: encode(salt), iv: encode(iv), ciphertext: encode(ciphertext),
  })
}

describe("encrypted private backups", () => {
  it("round trips a private JSON payload without exposing its text", async () => {
    const plaintext = JSON.stringify({ trip: "Private family draft", confirmationCode: "LOCAL-ONLY" })
    const encrypted = await encryptPrivateBackup(plaintext, passphrase)
    expect(encrypted).not.toContain("Private family draft")
    expect(encrypted).not.toContain("LOCAL-ONLY")
    expect(isEncryptedBackup(JSON.parse(encrypted))).toBe(true)
    await expect(decryptPrivateBackup(encrypted, passphrase)).resolves.toBe(plaintext)
  })

  it("opens legacy uncompressed v1 backups after moving new exports to gzip v2", async () => {
    const plaintext = JSON.stringify({ trip: "previous family copy", detail: "kept private" })
    const encrypted = await createLegacyV1Envelope(plaintext)
    await expect(decryptPrivateBackup(encrypted, passphrase)).resolves.toBe(plaintext)
  })

  it("rejects a short passphrase, a wrong passphrase, and tampered ciphertext", async () => {
    await expect(encryptPrivateBackup("{}", "short")).rejects.toThrow("at least 12")
    const encrypted = await encryptPrivateBackup("{\"ok\":true}", passphrase)
    await expect(decryptPrivateBackup(encrypted, "another-wrong-passphrase")).rejects.toThrow("incorrect")
    const envelope = JSON.parse(encrypted) as { ciphertext: string }
    envelope.ciphertext = `${envelope.ciphertext.slice(0, -4)}AAAA`
    await expect(decryptPrivateBackup(JSON.stringify(envelope), passphrase)).rejects.toThrow("incorrect")
  })

  it("rejects unsupported or cost-amplified envelope parameters before derivation", async () => {
    const encrypted = JSON.parse(await encryptPrivateBackup("{}", passphrase)) as { iterations: number }
    encrypted.iterations = 2_000_000_000
    await expect(decryptPrivateBackup(JSON.stringify(encrypted), passphrase)).rejects.toThrow("not supported")
  })
})
