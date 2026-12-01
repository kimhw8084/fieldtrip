import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { unzipSync, strFromU8 } from "fflate"

const [archivePath, outputPath] = process.argv.slice(2)
if (!archivePath || !outputPath) {
  throw new Error("Usage: node scripts/build-mlit-sapporo-rail.mjs <N02-25_GML.zip> <output.json>")
}

const archive = unzipSync(new Uint8Array(readFileSync(resolve(archivePath))))
const prefix = "N02-25_GML/UTF-8/"
const bounds = [140.7, 42.5, 141.9, 43.4]

function insideBounds(coordinates) {
  return coordinates.some(([longitude, latitude]) =>
    longitude >= bounds[0] && longitude <= bounds[2] && latitude >= bounds[1] && latitude <= bounds[3],
  )
}

function parse(name) {
  const entry = archive[`${prefix}${name}`]
  if (!entry) throw new Error(`Missing official GeoJSON entry: ${name}`)
  return JSON.parse(strFromU8(entry))
}

const sections = parse("N02-25_RailroadSection.geojson").features
  .filter((feature) => insideBounds(feature.geometry.coordinates))
  .map((feature) => ({
    category: feature.properties.N02_001,
    line: feature.properties.N02_003,
    operator: feature.properties.N02_004,
    coordinates: feature.geometry.coordinates,
  }))

const stations = parse("N02-25_Station.geojson").features
  .filter((feature) => insideBounds(feature.geometry.coordinates))
  .map((feature) => ({
    category: feature.properties.N02_001,
    line: feature.properties.N02_003,
    operator: feature.properties.N02_004,
    name: feature.properties.N02_005,
    code: feature.properties.N02_005c,
    coordinates: feature.geometry.coordinates,
  }))

const output = {
  source: "National Land Numerical Information Railway Data N02-25",
  sourceUrl: "https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-2025.html",
  attribution: "National Land Numerical Information (Railway data, N02-25), Ministry of Land, Infrastructure, Transport and Tourism, Japan. Filtered and processed by Fieldtrip.",
  license: "CC BY 4.0",
  licenseUrl: "https://nlftp.mlit.go.jp/ksj/other/agreement.html",
  archiveSha256: "aaf76af133b2e771e538fabc4646d2e443dc1d5a67b221382a28d744e706cc9f",
  releaseThrough: "2025-12-31",
  accessedAt: "2026-11-29",
  processing: `Filtered to source features intersecting [${bounds.join(", ")}] for local Sapporo-area matching. Geometry and Japanese source labels are retained; this does not add timetable or live-service data.`,
  sections,
  stations,
}

writeFileSync(resolve(outputPath), `${JSON.stringify(output)}\n`)
console.log(`Wrote ${sections.length} rail sections and ${stations.length} station features.`)
