jest.mock("server-only", () => ({}), { virtual: true })

import type { TrackingConfig } from "../types"
import { getTrackingConfig } from "../config"
import { pixelIds } from "../../../../security-headers"
import { runningPixels } from "../running-pixels"

// Ad pixels and Clarity load only when TRACKING_ENABLED=true, whatever ids are set.
// Each test starts a fresh engine (the engine is a module-level singleton).

jest.mock("../consent", () => ({ evaluateConsent: () => ({ adPixels: true, fingerprint: false }), readSignals: jest.fn() }))
jest.mock("../fingerprint", () => ({ getDeviceFingerprint: jest.fn() }))
jest.mock("../storage", () => ({ randomHex: () => "abcdef0123456789", getVisitorId: () => "vis_test", touchSession: () => ({ id: "ses_test", isNew: false }) }))
jest.mock("../transport", () => ({ flush: jest.fn(), holdFlush: jest.fn(), queueEvent: jest.fn(), startTransport: jest.fn() }))
jest.mock("../track", () => ({ attachSink: jest.fn() }))
jest.mock("../pixels", () => ({
  loadClarity: jest.fn(() => ({ apply: jest.fn() })),
  loadAds: jest.fn(() => ({ pageView: jest.fn(), event: jest.fn() })),
}))

const ALL_IDS = {
  NEXT_PUBLIC_GA4_ID: "G-ABCD1234",
  NEXT_PUBLIC_META_PIXEL_ID: "1234567890",
  NEXT_PUBLIC_TIKTOK_PIXEL_ID: "ABCDEFGH12",
  NEXT_PUBLIC_CLARITY_ID: "abcdef12",
}

beforeEach(() => {
  jest.resetModules()
  jest.clearAllMocks()
})

async function runPageView(config: TrackingConfig) {
  const location = { href: "https://example.com/us/store", pathname: "/us/store", search: "", assign: jest.fn(), replace: jest.fn(), reload: jest.fn() }
  const win = {
    location,
    document: { referrer: "" },
    performance: { getEntriesByType: () => [{ name: "https://example.com/us/store" }] },
    history: { pushState: jest.fn(), replaceState: jest.fn() },
    addEventListener: jest.fn(),
    requestIdleCallback: (fn: () => void) => fn(),
    localStorage: { getItem: () => null, setItem: jest.fn(), removeItem: jest.fn() },
  }
  Object.assign(globalThis, { window: win, location, document: win.document })
  try {
    const { startEngine } = await import("../engine")
    const { attachSink } = await import("../track")
    const pixels = await import("../pixels")
    startEngine(config)
    jest.mocked(attachSink).mock.calls[0][0]({ type: "page_view", path: "/us/store" })
    for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve))
    return { loadAds: pixels.loadAds, loadClarity: pixels.loadClarity }
  } finally {
    Reflect.deleteProperty(globalThis, "window")
    Reflect.deleteProperty(globalThis, "location")
    Reflect.deleteProperty(globalThis, "document")
  }
}

describe("pixels follow TRACKING_ENABLED", () => {
  it("loads no ad pixel and no Clarity with every id set and tracking off (ids alone are not consent to run)", async () => {
    const config = getTrackingConfig({ ...ALL_IDS, CONSENT_MODE: "off" })
    expect(config.enabled).toBe(false)
    const { loadAds, loadClarity } = await runPageView(config)
    expect(loadAds).not.toHaveBeenCalled()
    expect(loadClarity).not.toHaveBeenCalled()
  })

  it("loads the ad pixels and Clarity with every id set and tracking on", async () => {
    const config = getTrackingConfig({ ...ALL_IDS, TRACKING_ENABLED: "true", CONSENT_MODE: "off" })
    const { loadAds, loadClarity } = await runPageView(config)
    expect(loadAds).toHaveBeenCalledWith(expect.objectContaining({ ga4: "G-ABCD1234", meta: "1234567890", tiktok: "ABCDEFGH12" }))
    expect(loadClarity).toHaveBeenCalledWith("abcdef12")
  })

  it.each(Object.entries(ALL_IDS))("a single id (%s) alone loads nothing with tracking off", async (name, value) => {
    const { loadAds, loadClarity } = await runPageView(getTrackingConfig({ [name]: value, CONSENT_MODE: "off" }))
    expect(loadAds).not.toHaveBeenCalled()
    expect(loadClarity).not.toHaveBeenCalled()
  })
})

describe("the CSP and the engine agree on which pixels may run", () => {
  it.each([
    [{}],
    [{ ...ALL_IDS }],
    [{ ...ALL_IDS, TRACKING_ENABLED: "true" }],
    [{ ...ALL_IDS, TRACKING_ENABLED: "TRUE" }],
    [{ ...ALL_IDS, TRACKING_ENABLED: "yes" }],
    [{ NEXT_PUBLIC_GA4_ID: "not-an-id", TRACKING_ENABLED: "true" }],
    [{ NEXT_PUBLIC_TRACKING_ENABLED: "true", NEXT_PUBLIC_CLARITY_ID: "abcdef12" }],
  ])("for %j", (env) => {
    const config = getTrackingConfig(env)
    const csp = pixelIds(env)
    expect(csp).toEqual(runningPixels(config))
  })
})
