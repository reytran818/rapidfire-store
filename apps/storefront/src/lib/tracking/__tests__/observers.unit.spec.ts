import { contactChannel, diffQuery, listName, scrollMarks } from "../observers"

describe("events derived from the page", () => {
  it("reads filter, sort and cart-sheet changes from the URL", () => {
    expect(diffQuery("", "?strain=indica")).toEqual([{ type: "filter_used", facet: "strain", on: true }])
    expect(diffQuery("?strain=indica,sativa", "?strain=indica")).toEqual([{ type: "filter_used", facet: "strain", on: false }])
    expect(diffQuery("", "?sort=price_asc")).toEqual([{ type: "sort_used", sort: "price_asc" }])
    expect(diffQuery("?sort=price_asc", "")).toEqual([{ type: "sort_used", sort: "newest" }])
    expect(diffQuery("", "?bag=1", 3)).toEqual([{ type: "cart_open", count: 3 }])
    // Search text in the URL is never read as an event.
    expect(diffQuery("", "?q=my+secret")).toEqual([])
    expect(diffQuery("?bag=1", "?bag=1&strain=hybrid")).toEqual([{ type: "filter_used", facet: "strain", on: true }])
  })

  it("names product lists", () => {
    expect(listName("/us")).toBe("home")
    expect(listName("/us/store")).toBe("store")
    expect(listName("/us/categories/flower")).toBe("category")
    expect(listName("/us/brands/acme")).toBe("brand")
    expect(listName("/us/deals")).toBe("deals")
    expect(listName("/us/products/x")).toBeNull()
    expect(listName("/us/checkout")).toBeNull()
  })

  it("recognises contact links", () => {
    expect(contactChannel("tel:+15555550100")).toBe("phone")
    expect(contactChannel("sms:+15555550100")).toBe("sms")
    expect(contactChannel("mailto:help@example.com")).toBe("email")
    expect(contactChannel("https://t.me/example")).toBe("telegram")
    expect(contactChannel("https://wa.me/15555550100")).toBe("whatsapp")
    expect(contactChannel("https://signal.me/#p/x")).toBe("signal")
    expect(contactChannel("https://example.com")).toBeNull()
    expect(contactChannel(null)).toBeNull()
  })

  it("passes each scroll mark once", () => {
    const passed = new Set<number>([25])
    expect(scrollMarks(500, 1000, passed)).toEqual([50])
    expect(scrollMarks(1000, 1000, new Set())).toEqual([25, 50, 75, 100])
    expect(scrollMarks(10, 0, new Set())).toEqual([])
  })
})
