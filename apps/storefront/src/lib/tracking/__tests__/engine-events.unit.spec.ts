jest.mock("server-only", () => ({}), { virtual: true })

import type { TrackEvent } from "../types"
import { getTrackingConfig } from "../config"

// One event key per event: the first-party row and every vendor call carry it. A purchase key is per order.

jest.mock("../consent", () => ({ evaluateConsent: () => ({ adPixels: true, fingerprint: false }), readSignals: jest.fn() }))
jest.mock("../fingerprint", () => ({ getDeviceFingerprint: jest.fn() }))
let counter = 0
jest.mock("../storage", () => ({
  randomHex: () => `rand${String(++counter).padStart(12, "0")}`,
  getVisitorId: () => "vis_test",
  touchSession: () => ({ id: "ses_test", isNew: false }),
}))
jest.mock("../transport", () => ({ flush: jest.fn(), holdFlush: jest.fn(), queueEvent: jest.fn(), startTransport: jest.fn() }))
jest.mock("../track", () => ({ attachSink: jest.fn() }))
const adEvent = jest.fn()
jest.mock("../pixels", () => ({
  loadClarity: jest.fn(() => ({ apply: jest.fn() })),
  loadAds: jest.fn(() => ({ pageView: jest.fn(), event: (...a: unknown[]) => adEvent(...a) })),
}))

async function engine() {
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
  const { startEngine } = await import("../engine")
  const { attachSink } = await import("../track")
  const transport = await import("../transport")
  startEngine(getTrackingConfig({ TRACKING_ENABLED: "true", CONSENT_MODE: "off", NEXT_PUBLIC_GA4_ID: "G-TEST0000", NEXT_PUBLIC_META_PIXEL_ID: "000000000000000", NEXT_PUBLIC_TIKTOK_PIXEL_ID: "TESTPIXEL" }))
  const sink = jest.mocked(attachSink).mock.calls[0][0] as (e: TrackEvent) => void
  sink({ type: "page_view", path: "/us/store" })
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve))
  return { sink, queued: jest.mocked(transport.queueEvent), flush: jest.mocked(transport.flush) }
}

beforeEach(() => {
  jest.resetModules()
  jest.clearAllMocks()
})
afterEach(() => {
  for (const k of ["window", "location", "document"]) Reflect.deleteProperty(globalThis, k)
})

describe("engine: shared event keys", () => {
  it("the add_to_cart row and the vendor call carry the same key", async () => {
    const { sink, queued } = await engine()
    queued.mockClear()
    adEvent.mockClear()
    sink({ type: "add_to_cart", items: [{ productId: "prod_1", variantId: "variant_1", price: 10, quantity: 1 }], currency: "usd" })
    const row = queued.mock.calls[0][0]
    expect(row).toMatchObject({ type: "add_to_cart", product_id: "prod_1" })
    expect(adEvent).toHaveBeenCalledTimes(1)
    expect(adEvent.mock.calls[0][2]).toBe(row.eid)
  })

  it("a purchase is keyed by its order, flushed at once, and the same key reaches the pixels", async () => {
    const { sink, queued, flush } = await engine()
    queued.mockClear()
    adEvent.mockClear()
    sink({ type: "purchase", orderId: "order_01ABC", displayId: 7, items: [], value: 10, currency: "usd" })
    expect(queued.mock.calls[0][0]).toMatchObject({ type: "purchase", order_id: "order_01ABC", eid: "p-order_01ABC" })
    expect(adEvent.mock.calls[0][2]).toBe("p-order_01ABC")
    expect(flush).toHaveBeenCalledWith(true)
  })

  it("a list page view also records view_item_list", async () => {
    const { queued } = await engine()
    expect(queued.mock.calls.map((c) => c[0].type)).toEqual(expect.arrayContaining(["page_view", "view_item_list"]))
  })
})
