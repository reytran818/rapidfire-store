import { defineConfig, devices } from "@playwright/test"
import path from "node:path"
import { artifacts, storefrontUrl } from "./safety.cjs"

export default defineConfig({
  testDir: __dirname,
  testMatch: "checkout.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  maxFailures: 1,
  timeout: 180_000,
  expect: { timeout: 30_000 },
  outputDir: path.join(artifacts, "playwright-results"),
  reporter: [["line"]],
  use: {
    baseURL: storefrontUrl,
    serviceWorkers: "block",
    trace: "off",
    screenshot: "off",
    video: "off",
  },
  projects: [
    { name: "webkit-iphone-15", use: { ...devices["iPhone 15"], browserName: "webkit" } },
    { name: "chromium-desktop", use: { browserName: "chromium", viewport: { width: 1440, height: 900 } } },
  ],
})
