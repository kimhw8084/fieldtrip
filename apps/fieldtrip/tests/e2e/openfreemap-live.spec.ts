import { expect, test } from "@playwright/test"
import { strToU8, zipSync } from "fflate"

function syntheticSapporoTrip() {
  const files: Record<string, unknown> = {
    "trip.json": { schema_version: "hokkaido-interchange-1.1", title: "Synthetic map verification", timezone: "Asia/Tokyo", constraints: {} },
    "itinerary.json": { "2027-02-01": { date: "2027-02-01", activities: [
      { id: "synthetic-sapporo-ride", mode: "jr", from_place: "synthetic-sapporo-a", to_place: "synthetic-sapporo-b", start: "09:10", duration_min: null, priority: "P1", timing_status: "unknown", title_ko: "Synthetic Sapporo connection" },
    ] } },
    "places.json": [
      { id: "synthetic-sapporo-a", name_ko: "Synthetic stop A", name_ja: "Synthetic stop A", coordinate_status: "sourced_representative_point", coordinate: [141.354, 43.061] },
      { id: "synthetic-sapporo-b", name_ko: "Synthetic stop B", name_ja: "Synthetic stop B", coordinate_status: "sourced_representative_point", coordinate: [141.365, 43.068] },
    ],
    "routes.json": [],
    "transport.json": [{ id: "synthetic-operator-source", from_place: "synthetic-sapporo-a", to_place: "synthetic-sapporo-b", mode: "jr", board: "Unknown", exit: "Unknown", status: "unverified" }],
    "evidence.json": [],
    "activity_runbook.json": [],
    "family.json": { party: { adults: 2, infant_months: null }, policy: [] },
  }
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, value]) => [name, strToU8(JSON.stringify(value))])))
}

test("OpenFreeMap renders a real basemap for a synthetic Sapporo itinerary", async ({ page }) => {
  test.skip(process.env.FIELDTRIP_LIVE_BASEMAP !== "1", "Manual live-provider qualification; run with FIELDTRIP_LIVE_BASEMAP=1.")

  const styleResponses: number[] = []
  const vectorTileResponses: number[] = []
  page.on("response", (response) => {
    const url = response.url()
    if (url === "https://tiles.openfreemap.org/styles/positron") styleResponses.push(response.status())
    if (url.includes("/backup_planet/")) vectorTileResponses.push(response.status())
  })

  await page.goto("/", { waitUntil: "domcontentloaded" })
  const zip = syntheticSapporoTrip()
  await page.locator('input[aria-label="Import data"]').setInputFiles({ name: "synthetic-sapporo.zip", mimeType: "application/zip", buffer: Buffer.from(zip) })
  await expect(page.getByRole("heading", { name: "Synthetic map verification" })).toBeVisible()
  await page.locator(".map-provider-pill").click()
  await expect(page.getByTestId("map-status")).toContainText("OpenFreeMap · route references", { timeout: 30_000 })
  await expect.poll(() => styleResponses.includes(200), { timeout: 30_000 }).toBe(true)
  await expect.poll(() => vectorTileResponses.some((status) => status === 200), { timeout: 30_000 }).toBe(true)
  await expect(page.locator(".maplibregl-ctrl-attrib")).toContainText(/OpenMapTiles|OpenFreeMap|OpenStreetMap/)
  await page.screenshot({ path: "/tmp/fieldtrip-openfreemap-live.png", fullPage: false })
})
