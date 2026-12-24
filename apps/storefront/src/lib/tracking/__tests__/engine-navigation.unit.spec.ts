import type { TrackingConfig } from "../types"

jest.mock("../consent", () => ({ evaluateConsent: () => ({ adPixels: true }), readSignals: jest.fn() }))
jest.mock("../fingerprint", () => ({ getDeviceFingerprint: jest.fn() }))
jest.mock("../storage", () => ({ randomHex: () => "abcdef0123456789", getVisitorId: jest.fn(() => "vis_test"), touchSession: jest.fn(() => ({ id: "ses_test", isNew: false })) }))
jest.mock("../transport", () => ({ flush: jest.fn(), holdFlush: jest.fn(), queueEvent: jest.fn(), startTransport: jest.fn() }))
jest.mock("../track", () => ({ attachSink: jest.fn() }))
jest.mock("../pixels", () => ({ loadClarity: jest.fn(() => ({ apply: jest.fn() })), loadAds: jest.fn(() => ({ pageView: jest.fn(), event: jest.fn() })) }))

it("guards query-only navigation even while the ad chunk is loading and abandons stale loads", async () => {
  const location = { href: "https://example.com/us/store", pathname: "/us/store", search: "", assign: jest.fn(), replace: jest.fn(), reload: jest.fn() }
  const originalReplace = jest.fn()
  const win = { location, performance: { getEntriesByType: () => [{ name: "https://example.com/us/store" }] }, history: { pushState: jest.fn(), replaceState: originalReplace }, addEventListener: jest.fn(), requestIdleCallback: jest.fn() }
  Object.assign(globalThis, { window: win, location })
  try {
    const { startEngine } = await import("../engine")
    const { attachSink } = await import("../track")
    const { loadAds } = await import("../pixels")
    startEngine({ enabled: true, ga4: "G-TEST", consentMode: "off" } as TrackingConfig)
    expect(win.addEventListener).toHaveBeenCalledWith("click", expect.any(Function), true)
    const sink = jest.mocked(attachSink).mock.calls[0][0]
    sink({ type: "page_view", path: "/us/store" })
    win.history.replaceState(null, "", "?feeling=relaxed")
    expect(originalReplace).not.toHaveBeenCalled()
    expect(location.replace).toHaveBeenCalledWith("https://example.com/us/store?feeling=relaxed")
    // A route change already underway when the chunk was requested must not load ads.
    location.search = "?feeling=relaxed"
    sink({ type: "page_view", path: "/us/store" })
    expect(location.reload).toHaveBeenCalled()
    await new Promise((resolve) => setImmediate(resolve))
    expect(loadAds).not.toHaveBeenCalled()
  } finally {
    Reflect.deleteProperty(globalThis, "window")
    Reflect.deleteProperty(globalThis, "location")
  }
})

// Every engine is a fresh browser document; the sink and pixel spies are module-local.
beforeEach(() => {
  jest.resetModules()
  jest.clearAllMocks()
})

it.each([
  ["?feeling=relaxed", "", "?feeling=relaxed"],
  ["?feeling=relaxed", "", ""],
  ["", "https://example.com/us/store?feeling=relaxed", ""],
])("keeps Clarity absent for a feeling landing or referrer (%s, %s)", async (initial, referrer, search) => {
  const location = { href: `https://example.com/us/store${search}`, pathname: "/us/store", search }
  const win = { location, document: { referrer }, performance: { getEntriesByType: () => [{ name: `https://example.com/us/store${initial}` }] }, history: { pushState: jest.fn(), replaceState: jest.fn() }, addEventListener: jest.fn() }
  Object.assign(globalThis, { window: win, location })
  try {
    const { startEngine } = await import("../engine")
    const { attachSink } = await import("../track")
    const { loadClarity } = await import("../pixels")
    startEngine({ enabled: true, clarity: "test", consentMode: "off" } as TrackingConfig)
    jest.mocked(attachSink).mock.calls[0][0]({ type: "page_view", path: "/us/store" })
    await new Promise((resolve) => setImmediate(resolve))
    expect(loadClarity).not.toHaveBeenCalled()
  } finally {
    Reflect.deleteProperty(globalThis, "window")
    Reflect.deleteProperty(globalThis, "location")
  }
})

it.each([false, true])("protects feeling chip navigation with Clarity %s loaded", async (loaded) => {
  const location = { href: "https://example.com/us/store", pathname: "/us/store", search: "", assign: jest.fn(), replace: jest.fn(), reload: jest.fn() }
  const originalReplace = jest.fn()
  const win = { location, performance: { getEntriesByType: () => [{ name: location.href }] }, history: { pushState: jest.fn(), replaceState: originalReplace }, addEventListener: jest.fn() }
  Object.assign(globalThis, { window: win, location })
  try {
    const { startEngine } = await import("../engine")
    const { attachSink } = await import("../track")
    const { loadClarity } = await import("../pixels")
    startEngine({ enabled: true, clarity: "test", consentMode: "off" } as TrackingConfig)
    const sink = jest.mocked(attachSink).mock.calls[0][0]
    sink({ type: "page_view", path: "/us/store" })
    if (loaded) {
      await new Promise((resolve) => setImmediate(resolve))
      expect(loadClarity).toHaveBeenCalledTimes(1)
    }
    win.history.replaceState(null, "", "?feeling=relaxed")
    expect(originalReplace).not.toHaveBeenCalled()
    expect(location.replace).toHaveBeenCalledWith("https://example.com/us/store?feeling=relaxed")
    location.search = "?feeling=relaxed"
    sink({ type: "page_view", path: "/us/store" })
    expect(location.reload).toHaveBeenCalled()
    await new Promise((resolve) => setImmediate(resolve))
    expect(loadClarity).toHaveBeenCalledTimes(loaded ? 1 : 0)
  } finally {
    Reflect.deleteProperty(globalThis, "window")
    Reflect.deleteProperty(globalThis, "location")
  }
})

it("still stops existing Clarity recording on masked cart routes", async () => {
  const location = { href: "https://example.com/us/store", pathname: "/us/store", search: "" }
  const win = { location, performance: { getEntriesByType: () => [{ name: location.href }] }, history: { pushState: jest.fn(), replaceState: jest.fn() }, addEventListener: jest.fn() }
  Object.assign(globalThis, { window: win, location })
  try {
    const { startEngine } = await import("../engine")
    const { attachSink } = await import("../track")
    const { loadClarity } = await import("../pixels")
    startEngine({ enabled: true, clarity: "test", consentMode: "off" } as TrackingConfig)
    const sink = jest.mocked(attachSink).mock.calls[0][0]
    sink({ type: "page_view", path: "/us/store" })
    await new Promise((resolve) => setImmediate(resolve))
    location.pathname = "/us/cart"
    sink({ type: "page_view", path: "/us/cart" })
    expect(jest.mocked(loadClarity).mock.results[0].value.apply).toHaveBeenLastCalledWith("/us/cart")
  } finally {
    Reflect.deleteProperty(globalThis, "window")
    Reflect.deleteProperty(globalThis, "location")
  }
})

it("does not reload Clarity-only sessions for ordinary catalogue filters", async () => {
  const location = { href: "https://example.com/us/store", pathname: "/us/store", search: "", assign: jest.fn(), replace: jest.fn(), reload: jest.fn() }
  const originalPush = jest.fn()
  const win = { location, performance: { getEntriesByType: () => [{ name: location.href }] }, history: { pushState: originalPush, replaceState: jest.fn() }, addEventListener: jest.fn() }
  Object.assign(globalThis, { window: win, location })
  try {
    const { startEngine } = await import("../engine")
    const { attachSink } = await import("../track")
    const { loadClarity } = await import("../pixels")
    startEngine({ enabled: true, clarity: "test", consentMode: "off" } as TrackingConfig)
    const sink = jest.mocked(attachSink).mock.calls[0][0]
    sink({ type: "page_view", path: "/us/store" })
    await new Promise((resolve) => setImmediate(resolve))
    win.history.pushState(null, "", "?category=flower&min=10&stock=1")
    expect(originalPush).toHaveBeenCalled()
    expect(location.assign).not.toHaveBeenCalled()
    location.search = "?category=flower&min=10&stock=1"
    sink({ type: "page_view", path: "/us/store" })
    expect(location.reload).not.toHaveBeenCalled()
    expect(loadClarity).toHaveBeenCalledTimes(1)
  } finally {
    Reflect.deleteProperty(globalThis, "window")
    Reflect.deleteProperty(globalThis, "location")
  }
})
