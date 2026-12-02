import { expect, test } from "@playwright/test"

const tripPackagePath = process.env.FIELDTRIP_HOKKAIDO_PACKAGE
const routeReferencesPath = process.env.FIELDTRIP_HOKKAIDO_ROUTE_REFERENCES
const mapPackPath = process.env.FIELDTRIP_HOKKAIDO_MAP_PACK

test("private Hokkaido import keeps sourced routes and the regional map available offline", async ({ page, context }, testInfo) => {
  test.skip(!tripPackagePath || !routeReferencesPath || !mapPackPath, "Private Hokkaido package, route references, and map pack paths are required.")
  test.setTimeout(300_000)

  await page.goto("/")
  await page.getByRole("button", { name: /Trip tools and library|More|여행 도구 및 보관함/ }).last().click()
  await page.locator('input[type="file"][accept*="text/markdown"]').setInputFiles(tripPackagePath!)
  await expect(page.getByRole("heading", { name: /Hokkaido/ })).toBeVisible({ timeout: 30_000 })

  await page.getByRole("button", { name: /Trip tools and library|More|여행 도구 및 보관함/ }).last().click()
  await page.locator('input[type="file"][aria-label*="경로"], input[type="file"][aria-label*="route references"]').setInputFiles(routeReferencesPath!)
  await expect(page.locator(".local-route-reference-import [role=status]")).toContainText("11 added")
  await page.locator("button.brand").click()
  const scenarios = page.locator('select[aria-label="시나리오"]')
  await expect(scenarios.locator("option")).toHaveCount(2)
  await expect(scenarios.locator("option").last()).toContainText(/보행 경로|walking routes/)

  const expectedCoverage = ["2/18", "5/25", "2/19", "0/20", "2/11"]
  for (const [index, coverage] of expectedCoverage.entries()) {
    await page.getByRole("button", { name: new RegExp(`Day ${index + 1}|일 ${index + 1}`) }).first().click()
    await expect(page.getByTestId("map-route-geometry-status")).toContainText(coverage)
  }

  await page.getByRole("button", { name: /Trip tools and library|More|여행 도구 및 보관함/ }).last().click()
  await page.locator('input[name="mapPack"]').setInputFiles(mapPackPath!)
  await page.locator('input[name="attribution"]').fill("© OpenStreetMap contributors · Protomaps Basemap · ESA WorldCover (CC BY 4.0)")
  await page.locator('input[name="licenseUrl"]').fill("https://github.com/protomaps/basemaps/blob/main/LICENSE_DATA.md")
  await page.locator('input[name="licensed"]').check()
  await page.getByRole("button", { name: /오프라인 팩 설치|Install offline map/ }).click()
  const offlineMapDetails = page.getByTestId("offline-map-section")
  await expect(offlineMapDetails).toContainText("hokkaido-2026-11-27.pmtiles", { timeout: 180_000 })
  await expect(offlineMapDetails).toContainText("118.0 MiB")

  await page.getByRole("button", { name: "fieldtrip", exact: true }).click()
  await page.getByRole("button", { name: /Day 2|일 2/ }).first().click()
  const showMore = page.getByRole("button", { name: /Show all \d+ route references|경로 \d+개 더 보기/ })
  if (await showMore.count()) await showMore.click()
  const referencedRoute = page.locator(".route-tray-row").filter({ hasText: /route reference|경로 참고/ }).first()
  await expect(referencedRoute).toBeVisible()
  await referencedRoute.click()
  await expect(page.locator(".map-frame")).toHaveAttribute("data-selected-route-geometry", "true")
  await expect(page.locator(".geometry-source")).toContainText("OpenStreetMap Hokkaido walking-route references")
  await expect(page.locator(".geometry-source")).toContainText("15 m")

  await expect(page.getByTestId("map-status")).toHaveAttribute("data-map-idle", "true")
  const outbound = new Set<string>()
  page.on("request", (request) => {
    const url = request.url()
    if (url.startsWith("https://")) outbound.add(new URL(url).hostname)
  })
  await context.setOffline(true)
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false)
  await page.reload({ waitUntil: "domcontentloaded" })

  await expect(page.getByRole("heading", { name: /Hokkaido/ })).toBeVisible({ timeout: 30_000 })
  await expect(page.locator(".map-provider-pill")).toContainText(/Offline regional pack|오프라인 지역 팩/)
  await page.getByRole("button", { name: /Day 2|일 2/ }).first().click()
  const offlineShowMore = page.getByRole("button", { name: /Show all \d+ route references|경로 \d+개 더 보기/ })
  if (await offlineShowMore.count()) await offlineShowMore.click()
  await page.locator(".route-tray-row").filter({ hasText: /route reference|경로 참고/ }).first().click()
  await expect(page.locator(".map-frame")).toHaveAttribute("data-selected-route-geometry", "true")
  await expect(page.getByTestId("map-status")).toHaveAttribute("data-map-idle", "true")
  await expect(page.locator(".maplibregl-canvas")).toBeVisible()
  expect([...outbound]).toEqual([])
  await page.screenshot({ path: testInfo.outputPath("hokkaido-offline-route.png") })
})
