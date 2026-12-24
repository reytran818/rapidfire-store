import { AGE_EXEMPT_PATH_SOURCE, isAgeExemptPath } from "../age-exempt"
import { isAdSafeLocation, isSensitivePath, isUnrecordedPath, safeLocation } from "../tracking/sensitive"

describe("age-exempt email-link pages", () => {
  it("covers exactly the unsubscribe and confirm pages, nothing else", () => {
    for (const path of ["/us/unsubscribe", "/us/unsubscribe/", "/us/email/confirm", "/us/email/confirm/"]) {
      expect(isAgeExemptPath(path)).toBe(true)
    }
    for (const path of ["/us", "/us/cart", "/us/cart/recover", "/us/account", "/us/products/x", "/us/unsubscribe/x", "/us/email", "/us/unsubscribed", "/unsubscribe", "/us/email/confirm/extra"]) {
      expect(isAgeExemptPath(path)).toBe(false)
    }
  })

  it("the inline boot script pattern is the same source", () => {
    expect(new RegExp(AGE_EXEMPT_PATH_SOURCE).test("/us/unsubscribe")).toBe(true)
  })
})

describe("tracking never sees the signed email links", () => {
  it.each(["/us/unsubscribe", "/us/email/confirm", "/us/cart/recover"])("%s is sensitive: no ad pixel, an anonymous address", (path) => {
    expect(isSensitivePath(path)).toBe(true)
    expect(isAdSafeLocation(path, "?t=v1.abc")).toBe(false)
    expect(safeLocation("https://shop.example.test", path, "?t=v1.abc")).toBe("https://shop.example.test/us/private")
  })

  it.each(["/us/unsubscribe", "/us/email/confirm"])("%s is not session-recorded", (path) => {
    expect(isUnrecordedPath(path)).toBe(true)
  })

  it("ordinary pages are unaffected", () => {
    expect(isSensitivePath("/us/products/blue-dream")).toBe(false)
    expect(isSensitivePath("/us/emailing")).toBe(false)
  })
})
