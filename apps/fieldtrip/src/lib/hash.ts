import { sha256 } from "@noble/hashes/sha2.js"

const chunkSize = 4 * 1024 * 1024

export function sha256Bytes(bytes: Uint8Array): string {
  return Array.from(sha256(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("")
}

export async function sha256Blob(blob: Blob, onProgress?: (percent: number) => void): Promise<string> {
  const hash = sha256.create()
  for (let offset = 0; offset < blob.size; offset += chunkSize) {
    const chunk = await blob.slice(offset, Math.min(offset + chunkSize, blob.size)).arrayBuffer()
    hash.update(new Uint8Array(chunk))
    onProgress?.(Math.round((Math.min(offset + chunkSize, blob.size) / blob.size) * 100))
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }
  return Array.from(hash.digest(), (byte) => byte.toString(16).padStart(2, "0")).join("")
}
