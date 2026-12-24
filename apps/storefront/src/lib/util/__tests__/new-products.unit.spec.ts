import { isNewProduct, listedAt, newWindowDaysFromEnv, NEW_PRODUCT_WINDOW_DAYS } from "../new-products"

const DAY = 24 * 60 * 60 * 1000
const now = Date.parse("2026-10-17T12:00:00Z")
const ago = (days: number) => new Date(now - days * DAY).toISOString()

describe("isNewProduct", () => {
  it("is new when created inside the window and in stock", () => {
    expect(isNewProduct({ listedAt: ago(3), soldOut: false, now, windowDays: 30 })).toBe(true)
  })

  it("is not new once the window has passed, however recent the rest of the catalog", () => {
    expect(isNewProduct({ listedAt: ago(31), soldOut: false, now, windowDays: 30 })).toBe(false)
  })

  it("counts the window's last day as inside it", () => {
    expect(isNewProduct({ listedAt: ago(30), soldOut: false, now, windowDays: 30 })).toBe(true)
  })

  it("is never new when sold out (the New list and its count are in stock only)", () => {
    expect(isNewProduct({ listedAt: ago(1), soldOut: true, now, windowDays: 30 })).toBe(false)
  })

  it("is not new without a usable creation time", () => {
    expect(isNewProduct({ listedAt: "", soldOut: false, now, windowDays: 30 })).toBe(false)
    expect(isNewProduct({ listedAt: "not a date", soldOut: false, now, windowDays: 30 })).toBe(false)
  })

  it("is not new when the window is zero or negative", () => {
    expect(isNewProduct({ listedAt: ago(0), soldOut: false, now, windowDays: 0 })).toBe(false)
  })

  it("defaults the window to 30 days", () => {
    expect(NEW_PRODUCT_WINDOW_DAYS).toBe(30)
  })
})

describe("newWindowDaysFromEnv", () => {
  it("reads a whole number of days and falls back to 30 for anything else", () => {
    expect(newWindowDaysFromEnv("45")).toBe(45)
    expect(newWindowDaysFromEnv(undefined)).toBe(30)
    expect(newWindowDaysFromEnv("")).toBe(30)
    expect(newWindowDaysFromEnv("abc")).toBe(30)
    expect(newWindowDaysFromEnv("0")).toBe(30)
    expect(newWindowDaysFromEnv("100000")).toBe(30)
  })
})

describe("listedAt", () => {
  it("uses the first publish date the server stamped, not the creation date", () => {
    // Drafted 40 days ago, published today: it is new from today.
    const listed = listedAt({ createdAt: ago(40), publishedAt: ago(0) })
    expect(listed).toBe(ago(0))
    expect(isNewProduct({ listedAt: listed, soldOut: false, now, windowDays: 30 })).toBe(true)
  })

  it("falls back to the creation date when no valid publish date is stored", () => {
    expect(listedAt({ createdAt: ago(3), publishedAt: undefined })).toBe(ago(3))
    expect(listedAt({ createdAt: ago(3), publishedAt: null })).toBe(ago(3))
    expect(listedAt({ createdAt: ago(3), publishedAt: "" })).toBe(ago(3))
    expect(listedAt({ createdAt: ago(3), publishedAt: "not a date" })).toBe(ago(3))
    expect(listedAt({ createdAt: ago(3), publishedAt: 12345 })).toBe(ago(3))
  })

  it("is empty when there is no creation date either, so the product is not new", () => {
    const listed = listedAt({ createdAt: null, publishedAt: undefined })
    expect(isNewProduct({ listedAt: listed, soldOut: false, now, windowDays: 30 })).toBe(false)
  })
})
