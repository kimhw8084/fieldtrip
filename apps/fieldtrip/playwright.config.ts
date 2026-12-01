import { defineConfig, devices } from "@playwright/test"

const port = process.env.FIELDTRIP_E2E_PORT ?? "4173"
const baseURL = process.env.FIELDTRIP_E2E_BASE_URL ?? `http://127.0.0.1:${port}`

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : 2,
  reporter: [["list"], ["html", { open: "never", outputFolder: process.env.FIELDTRIP_PRIVATE_PACKAGE ? "/tmp/fieldtrip-private-report" : "evidence/playwright-report" }]],
  outputDir: process.env.FIELDTRIP_PRIVATE_PACKAGE ? "/tmp/fieldtrip-private-test-results" : "evidence/test-results",
  timeout: 45_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL,
    trace: process.env.FIELDTRIP_PRIVATE_PACKAGE ? "off" : "retain-on-failure",
    screenshot: process.env.FIELDTRIP_PRIVATE_PACKAGE ? "off" : "only-on-failure",
    video: "off",
    serviceWorkers: "allow",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "tablet-webkit", use: { ...devices["Desktop Safari"], deviceScaleFactor: 1, hasTouch: true, viewport: { width: 810, height: 1080 } } },
    { name: "firefox", use: { ...devices["Desktop Firefox"], viewport: { width: 1440, height: 900 } } },
    { name: "webkit", use: { ...devices["Desktop Safari"], deviceScaleFactor: 1, viewport: { width: 1440, height: 900 } } },
    { name: "mobile-webkit", use: { ...devices["iPhone 13"], viewport: { width: 390, height: 844 } } },
  ],
  webServer: {
    command: `npm run preview -- --host 127.0.0.1 --port ${port} --strictPort --bypass-lock`,
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
})
