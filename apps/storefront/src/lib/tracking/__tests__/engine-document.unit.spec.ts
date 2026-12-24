import type { TrackEvent, TrackingConfig } from "../types"

jest.mock("../consent", () => ({ evaluateConsent: () => ({ adPixels: true }), readSignals: jest.fn() }))
jest.mock("../fingerprint", () => ({ getDeviceFingerprint: jest.fn() }))
jest.mock("../storage", () => ({ randomHex: () => "abcdef0123456789", getVisitorId: jest.fn(() => "vis_test"), touchSession: jest.fn(() => ({ id: "ses_test", isNew: false })) }))
jest.mock("../transport", () => ({ flush: jest.fn(), holdFlush: jest.fn(), queueEvent: jest.fn(), startTransport: jest.fn() }))
jest.mock("../track", () => ({ attachSink: jest.fn() }))
jest.mock("../pixels", () => ({ loadAds: jest.fn() }))

beforeEach(() => {
  jest.resetModules()
  jest.clearAllMocks()
})

it.each([
  ["https://example.com/us/store?feeling=relaxed", ""],
  ["https://example.com/us/store", "https://example.com/us/store?feeling=relaxed"],
])("keeps ads unloaded but preserves permitted deferred events for document %s and referrer %s", async (initial, referrer) => {
  const { startEngine } = await import("../engine")
  const { attachSink } = await import("../track")
  const { loadAds } = await import("../pixels")
  const stored = new Map<string, string>()
  const location = { href: "https://example.com/us/store", pathname: "/us/store", search: "" }
  const win = {
    location,
    performance: { getEntriesByType: () => [{ name: initial }] },
    document: { referrer },
    history: { pushState: jest.fn(), replaceState: jest.fn() },
    addEventListener: jest.fn(),
    requestIdleCallback: jest.fn(),
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
      removeItem: (key: string) => stored.delete(key),
    },
  }
  const config: TrackingConfig = { enabled: true, fingerprint: false, consentMode: "off", ga4: "G-TEST", meta: null, tiktok: null, clarity: null }
  Object.assign(globalThis, { window: win, location })
  try {
    startEngine(config)
    const sink = jest.mocked(attachSink).mock.calls[0][0]
    const events: TrackEvent[] = [
      { type: "begin_checkout", items: [], value: 20, currency: "USD" },
      { type: "purchase", orderId: "order_example", items: [], value: 20, currency: "USD" },
    ]
    for (const event of events) sink(event)
    sink({ type: "page_view", path: "/us/store" })
    await new Promise((resolve) => setImmediate(resolve))
    expect(loadAds).not.toHaveBeenCalled()
    const pending: { event: TrackEvent }[] = JSON.parse(stored.get("rf:ad-pending") ?? "[]")
    expect(pending.map(({ event }) => event.type)).toEqual(["begin_checkout", "purchase"])
  } finally {
    Reflect.deleteProperty(globalThis, "window")
    Reflect.deleteProperty(globalThis, "location")
  }
})
