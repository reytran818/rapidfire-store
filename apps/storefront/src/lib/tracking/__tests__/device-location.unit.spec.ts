jest.mock("../storage", () => ({ getVisitorId: () => "a".repeat(32), touchSession: () => ({ id: "sess-1234567", isNew: false }), readCookie: () => null, writeCookie: () => undefined }))

import { shareDeviceLocation } from "../device-location"

const position = { coords: { latitude: 34.05, longitude: -118.24, accuracy: 20 }, timestamp: 1_000 } as GeolocationPosition

describe("Use my location", () => {
  beforeEach(() => {
    Object.assign(globalThis, { window: { location: { pathname: "/us" } } })
  })
  afterEach(() => {
    Reflect.deleteProperty(globalThis, "window")
  })

  it("asks the browser only when called and posts the point to the first-party route", async () => {
    const getCurrentPosition = jest.fn((ok: PositionCallback) => ok(position))
    const post = jest.fn(async () => ({ ok: true }) as Response)
    expect(await shareDeviceLocation({ geo: { getCurrentPosition }, post, now: () => 2_000 })).toBe("saved")
    expect(getCurrentPosition).toHaveBeenCalledTimes(1)
    const [url, init] = post.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe("/api/vt/location")
    expect(JSON.parse(String(init.body))).toEqual({ vid: "a".repeat(32), sid: "sess-1234567", lat: 34.05, lon: -118.24, accuracy: 20, path: "/us", t: 1_000 })
  })

  it("stores nothing when the browser refuses", async () => {
    const post = jest.fn()
    const getCurrentPosition = jest.fn((_ok: PositionCallback, fail?: PositionErrorCallback | null) => fail?.({ code: 1 } as GeolocationPositionError))
    expect(await shareDeviceLocation({ geo: { getCurrentPosition }, post })).toBe("denied")
    expect(post).not.toHaveBeenCalled()
  })
})
