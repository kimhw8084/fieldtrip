import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { createHash } from "node:crypto"
import { unzipSync, strFromU8 } from "fflate"

const [railArchivePath, boundaryArchivePath, outputPath] = process.argv.slice(2)
if (!railArchivePath || !boundaryArchivePath || !outputPath) {
  throw new Error("Usage: node scripts/build-mlit-hokkaido-rail.mjs <N02-25_GML.zip> <N03-20260101_01_GML.zip> <output.json>")
}

const railArchiveBytes = new Uint8Array(readFileSync(resolve(railArchivePath)))
const boundaryArchiveBytes = new Uint8Array(readFileSync(resolve(boundaryArchivePath)))
const railArchiveSha256 = createHash("sha256").update(railArchiveBytes).digest("hex")
const boundaryArchiveSha256 = createHash("sha256").update(boundaryArchiveBytes).digest("hex")
if (railArchiveSha256 !== "aaf76af133b2e771e538fabc4646d2e443dc1d5a67b221382a28d744e706cc9f") {
  throw new Error(`Unexpected MLIT N02-25 archive SHA-256: ${railArchiveSha256}`)
}
if (boundaryArchiveSha256 !== "075eaa5ddd53689a4d2efb647fb85a8aed44d9a364d574402cb9208470254dc9") {
  throw new Error(`Unexpected MLIT N03-2026 archive SHA-256: ${boundaryArchiveSha256}`)
}
const railArchive = unzipSync(railArchiveBytes)
const boundaryArchive = unzipSync(boundaryArchiveBytes)
const railPrefix = "N02-25_GML/UTF-8/"
const boundaries = JSON.parse(strFromU8(boundaryArchive["N03-20260101_01.geojson"]))

function parseRail(name) {
  const entry = railArchive[`${railPrefix}${name}`]
  if (!entry) throw new Error(`Missing official GeoJSON entry: ${name}`)
  return JSON.parse(strFromU8(entry))
}

function ringBounds(ring) {
  return ring.reduce(([west, south, east, north], [longitude, latitude]) => [
    Math.min(west, longitude), Math.min(south, latitude), Math.max(east, longitude), Math.max(north, latitude),
  ], [Infinity, Infinity, -Infinity, -Infinity])
}

function pointOnSegment([x, y], [x1, y1], [x2, y2]) {
  const cross = (x - x1) * (y2 - y1) - (y - y1) * (x2 - x1)
  if (Math.abs(cross) > 1e-9) return false
  return x >= Math.min(x1, x2) - 1e-9 && x <= Math.max(x1, x2) + 1e-9
    && y >= Math.min(y1, y2) - 1e-9 && y <= Math.max(y1, y2) + 1e-9
}

function pointInRing(point, ring) {
  let inside = false
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index, index += 1) {
    const currentPoint = ring[index]
    const previousPoint = ring[previous]
    if (pointOnSegment(point, currentPoint, previousPoint)) return true
    const crossesLatitude = (currentPoint[1] > point[1]) !== (previousPoint[1] > point[1])
    if (crossesLatitude && point[0] < (previousPoint[0] - currentPoint[0]) * (point[1] - currentPoint[1]) / (previousPoint[1] - currentPoint[1]) + currentPoint[0]) {
      inside = !inside
    }
  }
  return inside
}

function pointInPolygon(point, rings) {
  return pointInRing(point, rings[0]) && !rings.slice(1).some((ring) => pointInRing(point, ring))
}

const cellSize = 0.1
const boundaryGrid = new Map()
const hokkaidoPolygons = boundaries.features
  .filter((feature) => feature.properties.N03_001 === "北海道")
  .flatMap((feature) => {
    const polygons = feature.geometry.type === "Polygon" ? [feature.geometry.coordinates] : feature.geometry.coordinates
    return polygons.map((rings) => ({ rings, bounds: ringBounds(rings[0]) }))
  })

for (const polygon of hokkaidoPolygons) {
  const [west, south, east, north] = polygon.bounds
  for (let longitudeCell = Math.floor(west / cellSize); longitudeCell <= Math.floor(east / cellSize); longitudeCell += 1) {
    for (let latitudeCell = Math.floor(south / cellSize); latitudeCell <= Math.floor(north / cellSize); latitudeCell += 1) {
      const key = `${longitudeCell}:${latitudeCell}`
      const cell = boundaryGrid.get(key) ?? []
      cell.push(polygon)
      boundaryGrid.set(key, cell)
    }
  }
}

if (hokkaidoPolygons.length === 0) throw new Error("The administrative boundary archive contains no Hokkaido polygons.")

function isInsideHokkaido([longitude, latitude]) {
  const candidates = boundaryGrid.get(`${Math.floor(longitude / cellSize)}:${Math.floor(latitude / cellSize)}`) ?? []
  return candidates.some(({ bounds, rings }) => longitude >= bounds[0] && longitude <= bounds[2]
    && latitude >= bounds[1] && latitude <= bounds[3] && pointInPolygon([longitude, latitude], rings))
}

function routeKey(properties) {
  return `${properties.N02_001 ?? properties.category}\u001f${properties.N02_004 ?? properties.operator}\u001f${properties.N02_003 ?? properties.line}`
}

const stationFeatures = parseRail("N02-25_Station.geojson").features
const stations = stationFeatures
  .filter((feature) => feature.geometry.coordinates.some(isInsideHokkaido))
  .map((feature) => ({
    category: feature.properties.N02_001,
    line: feature.properties.N02_003,
    operator: feature.properties.N02_004,
    name: feature.properties.N02_005,
    code: feature.properties.N02_005c,
    coordinates: feature.geometry.coordinates,
  }))

const hokkaidoRouteKeys = new Set(stations.map(routeKey))
const sections = parseRail("N02-25_RailroadSection.geojson").features
  .filter((feature) => hokkaidoRouteKeys.has(routeKey(feature.properties))
    && feature.geometry.coordinates.some(isInsideHokkaido))
  .map((feature) => ({
    category: feature.properties.N02_001,
    line: feature.properties.N02_003,
    operator: feature.properties.N02_004,
    coordinates: feature.geometry.coordinates,
  }))

const output = {
  source: "National Land Numerical Information Railway Data N02-25",
  sourceUrl: "https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-2025.html",
  attribution: "National Land Numerical Information (Railway data, N02-25), Ministry of Land, Infrastructure, Transport and Tourism, Japan. Hokkaido region selected using National Land Numerical Information (Administrative Areas, N03-2026). Filtered and processed by Fieldtrip.",
  license: "CC BY 4.0",
  licenseUrl: "https://nlftp.mlit.go.jp/ksj/other/agreement.html",
  archiveSha256: railArchiveSha256,
  releaseThrough: "2025-12-31",
  accessedAt: "2026-12-01",
  regionBoundary: {
    source: "National Land Numerical Information Administrative Areas N03-2026 (Hokkaido prefecture)",
    sourceUrl: "https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N03-2026.html",
    archiveSha256: boundaryArchiveSha256,
    releaseThrough: "2026-01-01",
    accessedAt: "2026-12-01",
    license: "CC BY 4.0",
    licenseUrl: "https://nlftp.mlit.go.jp/ksj/other/agreement.html",
  },
  processing: "Filtered N02 railway sections and station features using point-in-polygon membership in official Hokkaido administrative polygons from N03-2026. Geometry and Japanese source labels are retained; this does not add timetable, fare, transfer, station-entry, access, or live-service data.",
  sections,
  stations,
}

writeFileSync(resolve(outputPath), `${JSON.stringify(output)}\n`)
console.log(`Wrote ${sections.length} Hokkaido rail sections and ${stations.length} station features.`)
