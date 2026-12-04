import { defineConfig, devices } from "@playwright/test"
import { createServer } from "node:net"

async function findAvailablePort() {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Could not reserve a Playwright preview port.")
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  return address.port
}

const externalBaseUrl = process.env.FIELDTRIP_E2E_BASE_URL
const configuredPort = process.env.FIELDTRIP_E2E_PORT
const port = externalBaseUrl ? undefined : configuredPort ?? String(await findAvailablePort())
if (!externalBaseUrl && !configuredPort) process.env.FIELDTRIP_E2E_PORT = port
const baseURL = externalBaseUrl ?? `http://127.0.0.1:${port}`
const workers = process.env.FIELDTRIP_E2E_WORKERS
  ? Number(process.env.FIELDTRIP_E2E_WORKERS)
  : process.env.CI ? 2 : 1

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  workers,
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
  webServer: externalBaseUrl ? undefined : {
    command: `npm run preview -- --host 127.0.0.1 --port ${port} --strictPort --bypass-lock`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 30_000,
  },
})
