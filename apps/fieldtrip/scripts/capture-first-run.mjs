import { mkdir } from "node:fs/promises"
import { resolve } from "node:path"
import { chromium } from "@playwright/test"

const baseUrl = process.env.FIELDTRIP_PREVIEW_URL ?? "http://127.0.0.1:4173/"
const root = resolve(import.meta.dirname, "..")
const screenshotDir = resolve(root, "evidence/screenshots")
await mkdir(screenshotDir, { recursive: true })

const browser = await chromium.launch()
try {
  for (const [name, viewport] of [
    ["desktop", { width: 1440, height: 900 }],
    ["mobile", { width: 390, height: 844 }],
  ]) {
    const context = await browser.newContext({ viewport, serviceWorkers: "block" })
    const page = await context.newPage()
    await page.route("https://tile.openstreetmap.org/**", (route) => route.abort())
    await page.goto(baseUrl, { waitUntil: "networkidle" })
    await page.getByRole("heading", { name: "New trip" }).waitFor({ state: "visible" })
    await page.locator(".maplibregl-canvas").waitFor({ state: "visible" })
    await page.screenshot({ path: resolve(screenshotDir, `first-run-empty-${name}.png`), animations: "disabled" })
    await context.close()
  }
} finally {
  await browser.close()
}
