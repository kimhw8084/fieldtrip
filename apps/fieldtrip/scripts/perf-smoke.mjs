import { chromium, webkit, devices } from "@playwright/test"
import { writeFile } from "node:fs/promises"
import { resolve } from "node:path"

const url = process.env.FIELDTRIP_PERF_URL ?? "http://127.0.0.1:4173/"
const rounds = Math.max(3, Math.min(20, Number(process.env.FIELDTRIP_PERF_ROUNDS ?? 7)))
const iphone13 = devices["iPhone 13"]
const scenarios = [
  { name: "chromium-desktop-1440", engine: chromium, context: { viewport: { width: 1440, height: 900 } } },
  { name: "webkit-iphone13-emulation", engine: webkit, context: { userAgent: iphone13.userAgent, viewport: { width: 390, height: 844 }, screen: iphone13.screen, deviceScaleFactor: iphone13.deviceScaleFactor, isMobile: iphone13.isMobile, hasTouch: iphone13.hasTouch } },
]

function percentile(values, point) {
  if (!values.length) return null
  const ordered = [...values].sort((left, right) => left - right)
  return ordered[Math.min(ordered.length - 1, Math.ceil(point * ordered.length) - 1)]
}

async function measure(scenario) {
  const browser = await scenario.engine.launch()
  const browserVersion = browser.version()
  const samples = []
  try {
    for (let index = 0; index < rounds; index += 1) {
      const context = await browser.newContext({ ...scenario.context, serviceWorkers: "block" })
      const page = await context.newPage()
      await page.route("https://tile.openstreetmap.org/**", (route) => route.abort())
      const startedAt = Date.now()
      const response = await page.goto(url, { waitUntil: "domcontentloaded" })
      if (!response?.ok()) throw new Error(`${scenario.name}: app returned ${response?.status() ?? "no response"}`)
      await page.getByRole("heading", { name: "New trip" }).waitFor({ state: "visible" })
      const appReadyMs = await page.evaluate(() => performance.now())
      await page.locator(".maplibregl-canvas").waitFor({ state: "visible", timeout: 15_000 })
      await page.waitForFunction(() => {
        const status = document.querySelector(".map-status")?.textContent ?? ""
        return !/loading map/i.test(status)
      }, undefined, { timeout: 15_000 }).catch(() => undefined)
      const measured = await page.evaluate(() => {
        const navigation = performance.getEntriesByType("navigation")[0]
        const resources = performance.getEntriesByType("resource")
        const js = resources.filter((entry) => entry.name.endsWith(".js"))
        const mapChunk = js.find((entry) => /MapCanvas-[^/]+\.js/.test(entry.name))
        return {
          domContentLoadedMs: navigation?.domContentLoadedEventEnd ?? null,
          loadEventMs: navigation?.loadEventEnd || null,
          mapChunkTransferBytes: mapChunk?.transferSize ?? null,
          totalJsTransferBytes: js.reduce((sum, entry) => sum + (entry.transferSize ?? 0), 0),
          mapStatus: document.querySelector(".map-status")?.textContent?.trim() ?? null,
        }
      })
      samples.push({
        appReadyMs: Math.round(appReadyMs),
        mapReadyMs: Math.round(Date.now() - startedAt),
        ...measured,
      })
      await context.close()
    }
  } finally {
    await browser.close()
  }

  const summarize = (key) => {
    const values = samples.map((sample) => sample[key]).filter((value) => typeof value === "number" && value > 0)
    return { p50: percentile(values, 0.5), p95: percentile(values, 0.95) }
  }
  return {
    scenario: scenario.name,
    browserVersion,
    rounds,
    appReadyMs: summarize("appReadyMs"),
    mapReadyMs: summarize("mapReadyMs"),
    mapChunkTransferBytes: summarize("mapChunkTransferBytes"),
    totalJsTransferBytes: summarize("totalJsTransferBytes"),
    mapStatus: samples.at(-1)?.mapStatus ?? null,
    samples,
  }
}

const results = []
for (const scenario of scenarios) results.push(await measure(scenario))
const output = {
  generatedAt: new Date().toISOString(),
  url,
  rounds,
  appData: "neutral empty first-run draft; no trip or private data",
  browserCache: "fresh context each round",
  externalBasemap: "blocked",
  networkThrottling: "none",
  results,
}
const json = `${JSON.stringify(output, null, 2)}\n`
if (process.env.FIELDTRIP_PERF_OUTPUT) await writeFile(resolve(process.env.FIELDTRIP_PERF_OUTPUT), json)
process.stdout.write(json)
