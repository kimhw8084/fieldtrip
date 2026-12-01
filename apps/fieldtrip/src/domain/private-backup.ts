import { Gunzip, gzipSync } from "fflate"

const FORMAT = "fieldtrip-encrypted-backup"
const VERSION = 2
const LEGACY_VERSION = 1
const ITERATIONS = 600_000
const MAX_PLAINTEXT_BYTES = 30_000_000
const MAX_LEGACY_PLAINTEXT_BYTES = 10_000_000
const MAX_ENVELOPE_BYTES = 15_000_000
function aadFor(version: number): Uint8Array {
  return new TextEncoder().encode(`${FORMAT}:v${version}:PBKDF2-SHA-256:${ITERATIONS}:AES-256-GCM`)
}

type Envelope = {
  format: typeof FORMAT
  version: typeof VERSION | typeof LEGACY_VERSION
  kdf: "PBKDF2-SHA-256"
  iterations: typeof ITERATIONS
  cipher: "AES-256-GCM"
  compression?: "gzip"
  salt: string
  iv: string
  ciphertext: string
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = ""
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  }
  return btoa(binary)
}

function decodeBase64(value: string): Uint8Array {
  if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    throw new Error("Encrypted backup is malformed.")
  }
  const binary = atob(value)
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

function copyToArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return Uint8Array.from(bytes).buffer as ArrayBuffer
}

function parseEnvelope(value: unknown): Envelope {
  if (!value || typeof value !== "object") throw new Error("Encrypted backup is malformed.")
  const item = value as Partial<Envelope>
  const supportedVersion = item.version === LEGACY_VERSION || item.version === VERSION
  const supportedCompression = item.version === LEGACY_VERSION
    ? item.compression === undefined
    : item.compression === "gzip"
  if (item.format !== FORMAT || !supportedVersion || !supportedCompression || item.kdf !== "PBKDF2-SHA-256" || item.iterations !== ITERATIONS || item.cipher !== "AES-256-GCM" || typeof item.salt !== "string" || typeof item.iv !== "string" || typeof item.ciphertext !== "string") {
    throw new Error("Encrypted backup format is not supported.")
  }
  const salt = decodeBase64(item.salt)
  const iv = decodeBase64(item.iv)
  const ciphertext = decodeBase64(item.ciphertext)
  if (salt.length !== 16 || iv.length !== 12 || ciphertext.length < 16 || ciphertext.length > MAX_ENVELOPE_BYTES) {
    throw new Error("Encrypted backup size or parameters are invalid.")
  }
  return item as Envelope
}

function deriveAesKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const password = copyToArrayBuffer(new TextEncoder().encode(passphrase))
  return crypto.subtle.importKey("raw", password, "PBKDF2", false, ["deriveKey"]).then((key) =>
    crypto.subtle.deriveKey(
      { name: "PBKDF2", hash: "SHA-256", salt: copyToArrayBuffer(salt), iterations: ITERATIONS },
      key,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    ),
  )
}

export function isEncryptedBackup(value: unknown): boolean {
  return Boolean(value && typeof value === "object" && (value as { format?: unknown }).format === FORMAT)
}

export async function encryptPrivateBackup(plaintext: string, passphrase: string): Promise<string> {
  if (passphrase.length < 12) throw new Error("Use a passphrase with at least 12 characters.")
  const data = new TextEncoder().encode(plaintext)
  if (data.byteLength > MAX_PLAINTEXT_BYTES) throw new Error("Backup exceeds the 30 MB uncompressed limit.")
  const compressed = gzipSync(data, { level: 6 })
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await deriveAesKey(passphrase, salt)
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv: copyToArrayBuffer(iv), additionalData: copyToArrayBuffer(aadFor(VERSION)), tagLength: 128 }, key, copyToArrayBuffer(compressed))
  const envelope: Envelope = {
    format: FORMAT,
    version: VERSION,
    kdf: "PBKDF2-SHA-256",
    iterations: ITERATIONS,
    cipher: "AES-256-GCM",
    compression: "gzip",
    salt: encodeBase64(salt),
    iv: encodeBase64(iv),
    ciphertext: encodeBase64(new Uint8Array(ciphertext)),
  }
  const result = JSON.stringify(envelope)
  if (new TextEncoder().encode(result).byteLength > MAX_ENVELOPE_BYTES) throw new Error("Encrypted backup exceeds the 15 MB file limit.")
  return result
}

export async function decryptPrivateBackup(envelopeText: string, passphrase: string): Promise<string> {
  if (passphrase.length < 12) throw new Error("Use the same passphrase that protected this backup.")
  if (new TextEncoder().encode(envelopeText).byteLength > MAX_ENVELOPE_BYTES) throw new Error("Encrypted backup exceeds the 15 MB file limit.")
  let parsed: unknown
  try { parsed = JSON.parse(envelopeText) as unknown }
  catch { throw new Error("Encrypted backup is not valid JSON.") }
  const envelope = parseEnvelope(parsed)
  const key = await deriveAesKey(passphrase, decodeBase64(envelope.salt))
  let plaintext: ArrayBuffer
  try {
    plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: copyToArrayBuffer(decodeBase64(envelope.iv)), additionalData: copyToArrayBuffer(aadFor(envelope.version)), tagLength: 128 },
      key,
      copyToArrayBuffer(decodeBase64(envelope.ciphertext)),
    )
  } catch {
    throw new Error("Passphrase is incorrect or the encrypted backup was modified.")
  }

  if (envelope.version === LEGACY_VERSION) {
    if (plaintext.byteLength > MAX_LEGACY_PLAINTEXT_BYTES) throw new Error("Legacy encrypted backup exceeds the 10 MB plaintext limit.")
    try { return new TextDecoder("utf-8", { fatal: true }).decode(plaintext) }
    catch { throw new Error("Encrypted backup does not contain valid UTF-8 data.") }
  }

  const chunks: Uint8Array[] = []
  let outputBytes = 0
  let completed = false
  try {
    const gunzip = new Gunzip((chunk, final) => {
      outputBytes += chunk.byteLength
      if (outputBytes > MAX_PLAINTEXT_BYTES) throw new Error("Backup exceeds the 30 MB uncompressed limit.")
      chunks.push(chunk)
      if (final) completed = true
    })
    gunzip.push(new Uint8Array(plaintext), true)
  } catch {
    throw new Error("Encrypted backup data is invalid or exceeds the 30 MB uncompressed limit.")
  }
  if (!completed) throw new Error("Encrypted backup data is incomplete.")
  const data = new Uint8Array(outputBytes)
  let offset = 0
  for (const chunk of chunks) {
    data.set(chunk, offset)
    offset += chunk.byteLength
  }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(data) }
  catch { throw new Error("Encrypted backup does not contain valid UTF-8 data.") }
}
