import { createHash } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"
import { resolve } from "node:path"

const sourcePath = resolve("public/sw.js")
const manifestPath = resolve("dist/asset-manifest.json")
const outputPath = resolve("dist/sw.js")
const [source, manifest, output] = await Promise.all([
  readFile(sourcePath),
  readFile(manifestPath),
  readFile(outputPath, "utf8"),
])
const buildId = createHash("sha256").update(source).update(manifest).digest("hex").slice(0, 16)
const marker = "__FIELDTRIP_BUILD_ID__"

if (!output.includes(marker)) throw new Error("Built service worker cache marker is missing")
await writeFile(outputPath, output.replace(marker, buildId))
process.stdout.write(`Stamped service worker cache for build ${buildId}\n`)
