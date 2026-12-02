import { expect, test } from "@playwright/test"
import { mkdirSync } from "node:fs"
import { join, resolve } from "node:path"

const tripPackagePath = process.env.FIELDTRIP_PRIVATE_HOKKAIDO_PACKAGE
const routeReferencesPath = process.env.FIELDTRIP_PRIVATE_HOKKAIDO_ROUTE_REFERENCES
const mapPackPath = process.env.FIELDTRIP_PRIVATE_HOKKAIDO_MAP_PACK
const evidenceDirectory = process.env.FIELDTRIP_PRIVATE_EVIDENCE_DIR

test("the current Hokkaido package keeps its regional map usable offline", async ({ page, context }, testInfo) => {
  test.skip(!tripPackagePath || !routeReferencesPath || !mapPackPath, "Local private Hokkaido package, walking-route reference package, and regional map pack paths are required.")
  test.setTimeout(420_000)

  await page.goto("/", { waitUntil: "domcontentloaded" })
  await page.getByRole("button", { name: /Trip tools and library|여행 도구 및 보관함/ }).click()
  await page.locator('input[aria-label="Import data"]').setInputFiles(resolve(tripPackagePath!))

  const dateChips = page.locator(".date-chip:not(.all-days)")
  await expect(dateChips).toHaveCount(5, { timeout: 120_000 })
  await page.getByRole("button", { name: /Trip tools and library|여행 도구 및 보관함/ }).click()
  await page.getByLabel(/Import local route references|로컬 경로 참조 가져오기/).setInputFiles(resolve(routeReferencesPath!))
  const referenceStatus = page.locator(".local-route-reference-import [role=status]")
  await expect(referenceStatus).toContainText(/Local OSM references · \d+ added/)
  await expect(referenceStatus).toContainText("Transit service, departure times and access remain unverified")
  await page.locator(".brand").click()

  const dayCoverage: string[] = []
  let referenceDayIndex = -1
  for (let index = 0; index < 5; index += 1) {
    await dateChips.nth(index).click()
    const coverage = page.getByTestId("map-route-geometry-status")
    const accessibleCoverage = await coverage.getAttribute("aria-label") ?? ""
    await expect(coverage).toHaveAttribute("aria-label", /^(?:\d+\/\d+ segments|구간 \d+\/\d+)/)
    dayCoverage.push(accessibleCoverage)
    if (referenceDayIndex < 0 && !/^(?:0\/|구간 0\/)/.test(accessibleCoverage)) referenceDayIndex = index
  }
  expect(dayCoverage).toHaveLength(5)
  expect(referenceDayIndex).toBeGreaterThanOrEqual(0)

  await page.getByRole("button", { name: /Trip tools and library|여행 도구 및 보관함/ }).click()
  const offlineMapSection = page.getByTestId("offline-map-section")
  const storedPackLabel = offlineMapSection.getByText(/Offline map stored on this device|이 기기에 저장된 오프라인 지도/)
  if (!(await storedPackLabel.count())) {
    await page.locator('input[name="mapPack"]').setInputFiles(resolve(mapPackPath!))
    await page.locator('input[name="attribution"]').fill("© OpenStreetMap contributors · Protomaps Basemap · ESA WorldCover (CC BY 4.0)")
    await page.locator('input[name="licenseUrl"]').fill("https://github.com/protomaps/basemaps/blob/main/LICENSE_DATA.md")
    await page.locator('input[name="licensed"]').check()
    await page.getByRole("button", { name: /Install offline map|오프라인 팩 설치/ }).click()

    const installCompletion = await page.waitForFunction(() => {
      const section = document.querySelector('[data-testid="offline-map-section"]')
      const storedLabel = section?.querySelector(".evidence-pill")?.textContent ?? ""
      const status = section?.querySelector(".map-pack-status")?.textContent ?? ""
      if (/Offline map stored on this device|이 기기에 저장된 오프라인 지도/.test(storedLabel)) return { state: "stored", status }
      if (status.startsWith("Offline pack rejected:")) return { state: "rejected", status }
      return false
    }, null, { timeout: 240_000 })
    const install = await installCompletion.jsonValue() as { state: string; status: string }
    expect(install.state, install.status).toBe("stored")
  }
  await expect(offlineMapSection).toContainText("118.0 MiB")

  await page.locator(".brand").click()
  await dateChips.nth(referenceDayIndex).click()
  const showMore = page.getByRole("button", { name: /Show all \d+ route references|경로 \d+개 더 보기/ })
  if (await showMore.count()) await showMore.click()
  const referencedRoute = page.locator(".route-tray-row").filter({ hasText: /route reference|경로 참고/i }).first()
  await expect(referencedRoute).toBeVisible()
  await referencedRoute.click()
  await expect(page.locator(".map-frame")).toHaveAttribute("data-selected-route-geometry", "true")
  await expect(page.locator(".geometry-source")).toContainText("OpenStreetMap Hokkaido walking-route references")
  await expect(page.locator(".segment-detail .inspector-facts > div").nth(2)).toContainText(/Unknown|알 수 없음/)
  await expect(page.getByTestId("map-status")).toHaveAttribute("data-map-idle", "true", { timeout: 30_000 })
  const localMapStatus = page.getByTestId("map-status")
  await expect(localMapStatus).toContainText(/Offline regional map · route references|오프라인 지역 지도 · 경로 참조/)
  if (evidenceDirectory) {
    mkdirSync(resolve(evidenceDirectory), { recursive: true })
    await page.screenshot({ path: join(resolve(evidenceDirectory), `hokkaido-v11-${testInfo.project.name}-desktop.png`) })
  }

  const outboundHosts = new Set<string>()
  const trackOutbound = (request: import("@playwright/test").Request) => {
    if (request.url().startsWith("https://")) outboundHosts.add(new URL(request.url()).hostname)
  }
  page.on("request", trackOutbound)
  await context.setOffline(true)
  try {
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false)
    await page.reload({ waitUntil: "domcontentloaded" })
    await expect(dateChips).toHaveCount(5, { timeout: 30_000 })
    await expect(page.locator(".map-provider-pill")).toContainText(/Offline regional pack|오프라인 지역 팩/)

    await page.setViewportSize({ width: 390, height: 844 })
    await page.locator(".mobile-nav button").first().click()
    await expect(page.locator(".app-shell")).toHaveAttribute("data-section", "map")
    await dateChips.nth(referenceDayIndex).click()
    const offlineShowMore = page.getByRole("button", { name: /Show all \d+ route references|경로 \d+개 더 보기/ })
    if (await offlineShowMore.count()) await offlineShowMore.click()
    const offlineRoute = page.locator(".route-tray-row").filter({ hasText: /route reference|경로 참고/i }).first()
    await expect(offlineRoute).toBeVisible()
    await offlineRoute.click()
    await expect(page.locator(".map-frame")).toHaveAttribute("data-selected-route-geometry", "true")
    await expect(page.locator(".geometry-source")).toContainText("OpenStreetMap Hokkaido walking-route references")
    await page.locator(".inspector").getByRole("button", { name: /Close|닫기/ }).click()

    const markerCounts: number[] = []
    for (let index = 0; index < 5; index += 1) {
      await dateChips.nth(index).click()
      await expect(localMapStatus).toContainText(/Offline regional map · route references|오프라인 지역 지도 · 경로 참조/)
      await expect(localMapStatus).toHaveAttribute("data-map-idle", "true", { timeout: 30_000 })
      markerCounts.push(await page.locator(".map-place-dot").count())
    }
    expect(markerCounts.every((count) => count > 0)).toBe(true)

    await dateChips.nth(referenceDayIndex).click()
    const finalShowMore = page.getByRole("button", { name: /Show all \d+ route references|경로 \d+개 더 보기/ })
    if (await finalShowMore.count()) await finalShowMore.click()
    const finalRoute = page.locator(".route-tray-row").filter({ hasText: /route reference|경로 참고/i }).first()
    await expect(finalRoute).toBeVisible()
    await finalRoute.click()
    await expect(page.locator(".map-frame")).toHaveAttribute("data-selected-route-geometry", "true")
    await expect(page.locator(".app-shell")).toHaveAttribute("data-section", "map")
    await expect(page.locator(".map-region")).toBeVisible()
    await expect(page.locator(".map-route-tray")).toBeVisible()
    await expect(page.getByTestId("map-route-geometry-status")).toHaveAttribute("aria-label", /^(?:[1-9]\d*\/\d+ segments|구간 [1-9]\d*\/\d+)/)
    await expect(localMapStatus).toHaveAttribute("data-map-idle", "true", { timeout: 30_000 })
    await expect.poll(() => page.evaluate(() => {
      const map = document.querySelector(".map-region")?.getBoundingClientRect()
      const inspector = document.querySelector(".inspector")?.getBoundingClientRect()
      return map && inspector ? Math.max(0, inspector.top - map.top) : 0
    })).toBeGreaterThanOrEqual(185)
    if (evidenceDirectory) {
      await page.screenshot({ path: join(resolve(evidenceDirectory), `hokkaido-v11-${testInfo.project.name}-mobile.png`) })
    }
    expect([...outboundHosts]).toEqual([])
  } finally {
    page.off("request", trackOutbound)
    if (!page.isClosed()) await context.setOffline(false)
  }
})
