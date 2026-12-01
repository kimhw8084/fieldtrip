import { expect, test, type Locator, type Page } from "@playwright/test"
import AxeBuilder from "@axe-core/playwright"
import { seedPortlandFamilyTrip } from "./portland-family-fixture"

async function activate(page: Page, locator: Locator) {
  const browser = page.context().browser()?.browserType().name()
  const mobileSafari = await page.evaluate(() => /iPhone|iPad|iPod/i.test(navigator.userAgent))
  if (browser === "webkit" && !mobileSafari) {
    await locator.focus()
    await locator.press("Enter")
  } else if (mobileSafari) await locator.tap()
  else await locator.click()
}

test("fresh install opens a blank local trip", async ({ page }) => {
  await page.goto("/")
  await expect(page.getByRole("heading", { name: "New trip" })).toBeVisible()
  await expect(page.getByTestId("empty-itinerary")).toBeVisible()
  await expect(page.locator(".activity-card")).toHaveCount(0)
  await expect(page.getByRole("button", { name: "Add first stop" })).toBeVisible()
})

test("synthetic itinerary supports Today directions and an accessible inspection", async ({ page }) => {
  await page.goto("/")
  await seedPortlandFamilyTrip(page)
  await expect(page.getByRole("heading", { name: "Portland family weekend · test fixture" })).toBeVisible()
  await expect(page.locator(".activity-card")).toHaveCount(3)
  await expect(page.getByText("Example stop 1A", { exact: true })).toBeVisible()

  await activate(page, page.getByRole("button", { name: "Today" }))
  const directions = page.getByRole("link", { name: "Open directions" })
  await expect(directions).toBeVisible()
  await expect(directions).toHaveAttribute("target", "_blank")
  const destination = new URL(await directions.getAttribute("href") ?? "")
  expect(destination.origin).toBe("https://www.google.com")
  expect(destination.pathname).toBe("/maps/dir/")
  expect(destination.searchParams.get("destination")).toBe("45.52,-122.681")

  const accessibility = await new AxeBuilder({ page })
    .include(".today-panel")
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze()
  expect(accessibility.violations.map((violation) => violation.id)).toEqual([])

  if ((page.viewportSize()?.width ?? 1440) <= 720) {
    await page.reload()
    await expect(page.locator(".app-shell")).toHaveAttribute("data-section", "map")
    await expect(page.locator(".app-shell")).toHaveAttribute("data-sheet", "compact")
    await expect(page.locator(".map-region")).toBeVisible()
    await expect.poll(() => page.locator(".map-place-dot").count()).toBeGreaterThan(0)
    await expect(page.getByTestId("map-status")).toHaveAttribute("data-map-idle", "true")
    const everyPinIsUnobstructed = await page.evaluate(() => {
      const map = document.querySelector(".map-region")?.getBoundingClientRect()
      const sheet = document.querySelector(".plan-pane")?.getBoundingClientRect()
      const pins = [...document.querySelectorAll(".map-place-dot")]
      const obstacles = [".map-top-controls > *", ".map-provider-note", ".map-status", ".map-route-tray", ".time-scrubber", ".maplibregl-ctrl"]
        .flatMap((selector) => [...document.querySelectorAll(selector)])
        .map((item) => item.getBoundingClientRect())
      if (!map || !sheet || pins.length === 0) return false
      return pins.every((pin) => {
        const bounds = pin.getBoundingClientRect()
        if (bounds.left < map.left || bounds.right > map.right || bounds.top < map.top || bounds.bottom > sheet.top) return false
        return obstacles.every((obstacle) => bounds.right <= obstacle.left || bounds.left >= obstacle.right || bounds.bottom <= obstacle.top || bounds.top >= obstacle.bottom)
      })
    })
    expect(everyPinIsUnobstructed).toBe(true)
  }
})
