jest.mock("server-only", () => ({}), { virtual: true })
jest.mock("../storage", () => ({
  getVisitorId: () => "a".repeat(32),
  touchSession: () => ({ id: "sess-1234567", isNew: false }),
  readCookie: () => null,
  writeCookie: () => undefined,
}))
jest.mock("@lib/util/shopper-ip", () => ({ getRequestShopperIp: async () => "8.8.4.4" }))

import { NextRequest } from "next/server"
import { POST } from "../../../app/api/vt/location/route"
import type { Signals } from "../consent"
import { locationAllowed, shareDeviceLocation } from "../device-location"

// Review events-pipeline-3, finding 3: precise location honours Global Privacy Control and the "Do Not Sell or
// Share" choice before the browser is asked, again before the point is posted, and at the proxy.

const position = { coords: { latitude: 34.05, longitude: -118.24, accuracy: 20 }, timestamp: 1_000 } as GeolocationPosition
const none: Signals = { gpc: false, dnss: false }

describe("Use my location honours the privacy choice", () => {
  beforeEach(() => {
    Object.assign(globalThis, { window: { location: { pathname: "/us" } } })
  })
  afterEach(() => {
    Reflect.deleteProperty(globalThis, "window")
  })

  it.each([
    ["Global Privacy Control", { gpc: true, dnss: false }],
    ["the Do Not Sell or Share choice", { gpc: false, dnss: true }],
  ])("with %s the browser is never asked and nothing is posted", async (_name, signals) => {
    const getCurrentPosition = jest.fn((ok: PositionCallback) => ok(position))
    const post = jest.fn(async () => ({ ok: true }) as Response)
    expect(locationAllowed(signals)).toBe(false)
    expect(await shareDeviceLocation({ geo: { getCurrentPosition }, post, signals: () => signals })).toBe("opted_out")
    expect(getCurrentPosition).not.toHaveBeenCalled()
    expect(post).not.toHaveBeenCalled()
  })

  it("a choice made while the browser prompt is open stops the post", async () => {
    let current: Signals = none
    const getCurrentPosition = jest.fn((ok: PositionCallback) => {
      current = { gpc: false, dnss: true }
      ok(position)
    })
    const post = jest.fn(async () => ({ ok: true }) as Response)
    expect(await shareDeviceLocation({ geo: { getCurrentPosition }, post, signals: () => current })).toBe("opted_out")
    expect(post).not.toHaveBeenCalled()
  })

  it("without a choice the point is still shared after the tap", async () => {
    const post = jest.fn(async () => ({ ok: true }) as Response)
    expect(await shareDeviceLocation({ geo: { getCurrentPosition: (ok: PositionCallback) => ok(position) }, post, signals: () => none })).toBe("saved")
    expect(post).toHaveBeenCalledTimes(1)
  })
})

describe("POST /api/vt/location enforces the signals it can see", () => {
  const env = { ...process.env }
  const realFetch = global.fetch
  let forwarded: jest.Mock
  beforeEach(() => {
    process.env.TRACKING_ENABLED = "true"
    process.env.MEDUSA_BACKEND_URL = "http://127.0.0.1:1"
    forwarded = jest.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 202 }))
    global.fetch = forwarded as unknown as typeof fetch
  })
  afterEach(() => {
    process.env = { ...env }
    global.fetch = realFetch
  })

  const body = JSON.stringify({ vid: "a".repeat(32), lat: 34.05, lon: -118.24, accuracy: 20 })
  const request = (headers: Record<string, string>) =>
    new NextRequest("https://shop.example.com/api/vt/location", { method: "POST", headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", ...headers }, body })

  it.each([
    ["Sec-GPC", { "sec-gpc": "1" }],
    ["the Do Not Sell or Share cookie", { cookie: "rf_vid=x; rf_dnss=1" }],
  ])("with %s nothing is forwarded", async (_name, headers) => {
    const res = await POST(request(headers))
    expect(res.status).toBe(204)
    expect(forwarded).not.toHaveBeenCalled()
  })

  it("forwards when no signal is present", async () => {
    const res = await POST(request({}))
    expect(res.status).toBe(204)
    expect(forwarded).toHaveBeenCalledTimes(1)
  })
})
