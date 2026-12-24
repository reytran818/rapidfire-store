import { clientIpOf } from "../client-ip"

const headers = { "x-real-ip": "203.0.113.9", "x-forwarded-for": "198.51.100.1, 203.0.113.10" }

describe("clientIpOf peer trust", () => {
  it.each(["127.0.0.1", "::1", "::ffff:127.0.0.1", "10.0.0.5", "192.168.1.4"])(
    "trusts forwarded headers from peer %s",
    (peer) => {
      expect(clientIpOf({ headers, socket: { remoteAddress: peer } })).toBe("203.0.113.9")
      expect(clientIpOf({ headers: { "x-forwarded-for": "198.51.100.1, 203.0.113.10" }, socket: { remoteAddress: peer } })).toBe("203.0.113.10")
    }
  )

  it("ignores forwarded headers from a public peer and uses the socket address", () => {
    expect(clientIpOf({ headers, socket: { remoteAddress: "192.0.2.77" } })).toBe("192.0.2.77")
    expect(clientIpOf({ headers, socket: { remoteAddress: "::ffff:192.0.2.77" } })).toBe("192.0.2.77")
  })

  it("falls back to req.ip as the peer when there is no socket address", () => {
    expect(clientIpOf({ headers, ip: "192.0.2.78" })).toBe("192.0.2.78")
  })

  it("stays unknown for a private peer with no usable header", () => {
    expect(clientIpOf({ headers: {}, socket: { remoteAddress: "127.0.0.1" } })).toBeNull()
  })
})
