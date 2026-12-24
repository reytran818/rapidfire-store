import {
  CART_LINK_TTL_SECONDS,
  cartToken,
  CONFIRM_TTL_SECONDS,
  confirmToken,
  resolveTokenSecret,
  signToken,
  unsubscribeToken,
  verifyToken,
} from "../tokens"

const SECRET = "unit-test-secret-0123456789"
const NOW = Date.parse("2026-10-11T12:00:00Z")

describe("email link tokens", () => {
  it("round-trips an unsubscribe token and never expires", () => {
    const token = unsubscribeToken("emlp_1", SECRET)
    const far = NOW + 10 * 365 * 24 * 3600 * 1000
    const result = verifyToken(token, "unsub", SECRET, far)
    expect(result).toEqual({ ok: true, payload: { p: "unsub", i: "emlp_1" } })
  })

  it("carries an id and a purpose only: no email, name or other personal data", () => {
    const token = cartToken("cart_01ABC", SECRET, NOW)
    const body = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"))
    expect(Object.keys(body).sort()).toEqual(["i", "p", "t", "x"])
    expect(body.i).toBe("cart_01ABC")
    expect(token).not.toContain("@")
  })

  it("refuses a token made for another purpose", () => {
    const unsub = unsubscribeToken("emlp_1", SECRET)
    expect(verifyToken(unsub, "confirm", SECRET)).toEqual({ ok: false, reason: "wrong_purpose" })
    expect(verifyToken(unsub, "cart", SECRET)).toEqual({ ok: false, reason: "wrong_purpose" })
    const cart = cartToken("cart_1", SECRET, NOW)
    expect(verifyToken(cart, "unsub", SECRET, NOW)).toEqual({ ok: false, reason: "wrong_purpose" })
  })

  it("refuses a tampered payload or signature and a different secret", () => {
    const token = unsubscribeToken("emlp_1", SECRET)
    const [v, body, sig] = token.split(".")
    const forgedBody = Buffer.from(JSON.stringify({ p: "unsub", i: "emlp_2" })).toString("base64url")
    expect(verifyToken(`${v}.${forgedBody}.${sig}`, "unsub", SECRET)).toEqual({ ok: false, reason: "bad_signature" })
    expect(verifyToken(`${v}.${body}.${sig.slice(0, -2)}AA`, "unsub", SECRET)).toEqual({
      ok: false,
      reason: "bad_signature",
    })
    expect(verifyToken(token, "unsub", "another-secret-0123456789")).toEqual({ ok: false, reason: "bad_signature" })
  })

  it("refuses a payload that claims no expiry when it was signed with one removed", () => {
    // A forged copy of a cart token with the expiry stripped has a different body, so the signature fails.
    const token = cartToken("cart_1", SECRET, NOW)
    const [v, , sig] = token.split(".")
    const stripped = Buffer.from(JSON.stringify({ p: "cart", i: "cart_1" })).toString("base64url")
    expect(verifyToken(`${v}.${stripped}.${sig}`, "cart", SECRET, NOW)).toEqual({ ok: false, reason: "bad_signature" })
  })

  it("expires cart links after 7 days and confirm links after 7 days", () => {
    const cart = cartToken("cart_1", SECRET, NOW)
    expect(verifyToken(cart, "cart", SECRET, NOW + (CART_LINK_TTL_SECONDS - 5) * 1000).ok).toBe(true)
    expect(verifyToken(cart, "cart", SECRET, NOW + (CART_LINK_TTL_SECONDS + 5) * 1000)).toEqual({
      ok: false,
      reason: "expired",
    })
    const confirm = confirmToken("emlp_1", NOW, SECRET, NOW)
    expect(verifyToken(confirm, "confirm", SECRET, NOW + (CONFIRM_TTL_SECONDS + 5) * 1000)).toEqual({
      ok: false,
      reason: "expired",
    })
  })

  it("binds a confirm token to the request time", () => {
    const token = confirmToken("emlp_1", NOW, SECRET, NOW)
    const result = verifyToken(token, "confirm", SECRET, NOW)
    expect(result.ok && result.payload.t).toBe(Math.floor(NOW / 1000))
  })

  it("rejects junk without throwing", () => {
    for (const junk of [undefined, null, 12, "", "abc", "v1.a.b", "v2.aaaa.bbbb", "v1..", "a".repeat(2000)]) {
      expect(verifyToken(junk, "unsub", SECRET).ok).toBe(false)
    }
    expect(verifyToken(signToken({ p: "unsub", i: "" }, SECRET), "unsub", SECRET).ok).toBe(false)
  })

  it("uses EMAIL_TOKEN_SECRET, falls back to JWT_SECRET, and refuses to run with neither", () => {
    expect(resolveTokenSecret({ EMAIL_TOKEN_SECRET: "a", JWT_SECRET: "b" })).toBe("a")
    expect(resolveTokenSecret({ JWT_SECRET: "b" })).toBe("b")
    expect(() => resolveTokenSecret({})).toThrow(/EMAIL_TOKEN_SECRET/)
  })
})
