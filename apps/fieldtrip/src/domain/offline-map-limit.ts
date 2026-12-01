export const maxOfflineMapPackBytes = 300 * 1024 * 1024

export const offlineMapVectorSourceLayers = ["earth", "landcover", "landuse", "water", "buildings", "roads", "boundaries", "places"] as const

export function missingOfflineMapVectorLayers(layerNames: Iterable<string>): string[] {
  const available = new Set(layerNames)
  return offlineMapVectorSourceLayers.filter((layer) => !available.has(layer))
}

export function isOfflineMapPackSizeSupported(sizeBytes: number): boolean {
  return Number.isSafeInteger(sizeBytes) && sizeBytes > 0 && sizeBytes <= maxOfflineMapPackBytes
}
