export const maxOfflineMapPackBytes = 300 * 1024 * 1024

export function isOfflineMapPackSizeSupported(sizeBytes: number): boolean {
  return Number.isSafeInteger(sizeBytes) && sizeBytes > 0 && sizeBytes <= maxOfflineMapPackBytes
}
