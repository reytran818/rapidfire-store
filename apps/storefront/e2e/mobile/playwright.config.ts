import { defineConfig, devices } from "@playwright/test"
import path from "node:path"

const port = Number(process.env.LANE_STOREFRONT_PORT)
if (port < 12000 || port > 12999 || !Number.isInteger(port)) {
  throw new Error("Mobile checks require a lane storefront port")
}
if (!process.env.LANE_OUT) throw new Error("Mobile checks require a lane artifact directory")
const artifacts = path.resolve(process.env.LANE_OUT)
const worktree = path.resolve(__dirname, "../../../..")
if (artifacts === worktree || artifacts.startsWith(worktree + path.sep)) {
  throw new Error("Mobile artifacts must be outside the worktree")
}

export default defineConfig({
  testDir: __dirname,
  testMatch: "*.spec.ts",
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 600_000,
  expect: { timeout: 120_000 },
  outputDir: path.join(artifacts, "mobile-results"),
  reporter: "line",
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    serviceWorkers: "block",
    actionTimeout: 120_000,
    navigationTimeout: 120_000,
    reducedMotion: "reduce",
    trace: "off",
    screenshot: "off",
    video: "off",
  },
  projects: (["light", "dark"] as const).flatMap((colorScheme) => [
    ...["iPhone 15", "iPhone SE"].map((device) => ({
      name: `${device}-${colorScheme}`,
      use: {
        ...devices[device], browserName: "webkit" as const, colorScheme,
        ...(device === "iPhone 15" ? { viewport: { width: 390, height: 844 } } : {}),
        launchOptions: process.env.MOBILE_WEBKIT_EXECUTABLE
          ? { executablePath: process.env.MOBILE_WEBKIT_EXECUTABLE }
          : {},
      },
    })),
    {
      name: `Chromium-375-${colorScheme}`,
      use: {
        ...devices["Pixel 7"], browserName: "chromium" as const,
        viewport: { width: 375, height: 812 }, colorScheme,
      },
    },
    {
      name: `Chromium-desktop-${colorScheme}`,
      testMatch: "layout.spec.ts",
      use: { browserName: "chromium" as const, viewport: { width: 1440, height: 900 }, colorScheme },
    },
  ]),
})
