import { buildChecklist, hasLabData, PRICING_LINK, RESTOCK_LINK, type ChecklistInput } from "../checklist"

const lab = (over: Partial<NonNullable<ChecklistInput["lab"]>> = {}): NonNullable<ChecklistInput["lab"]> => ({
  thc_percentage: 22,
  cbd_percentage: null,
  thc_mg_per_unit: null,
  thc_mg_total: null,
  coa_url: null,
  lab_tested_at: null,
  data_source: null,
  ...over,
})

const input = (over: Partial<ChecklistInput> = {}): ChecklistInput => ({
  status: "draft",
  description: "A description.",
  thumbnail: "https://example.com/a.webp",
  images: [{ alt: "A jar" }],
  variants: [
    { title: "1/8", usd_price: 30, stock: "ok" },
    { title: "1/4", usd_price: 55, stock: "ok" },
  ],
  lab: lab({ data_source: "coa_ai" }),
  brand: "acme",
  category_count: 1,
  in_sales_channel: true,
  coa_applied: false,
  warnings: { count: 0, reviewed: false },
  lab_applicable: true,
  ...over,
})

const item = (items: ReturnType<typeof buildChecklist>, key: string) => items.find((i) => i.key === key)!

describe("hasLabData: CBD-only products", () => {
  it.each(["cbd_percentage", "cbd_mg_per_unit", "cbd_mg_total"] as const)("%s with an applied certificate is lab data", (field) => {
    expect(hasLabData(lab({ thc_percentage: null, [field]: 12, coa_url: "https://example.com/c.pdf", lab_tested_at: "2026-09-01" }), true)).toBe(true)
  })
})

describe("hasLabData uses the certificate rule", () => {
  it("a bare certificate link with no numbers is not lab data", () => {
    expect(hasLabData(lab({ coa_url: "https://example.com/c.pdf", thc_percentage: null }))).toBe(false)
  })
  it("a link alone next to typed numbers is not lab data", () => {
    expect(hasLabData(lab({ coa_url: "https://example.com/c.pdf" }))).toBe(false)
  })
  it("hand-typed or bulk numbers are not lab data, even with a link and a test date", () => {
    for (const data_source of ["manual", "bulk_upload"]) {
      expect(hasLabData(lab({ data_source, coa_url: "https://example.com/c.pdf", lab_tested_at: "2026-09-01" }))).toBe(false)
    }
  })
  it("certificate-read data (coa_ai), an applied reading, or a link plus a test date count", () => {
    expect(hasLabData(lab({ data_source: "coa_ai" }))).toBe(true)
    expect(hasLabData(lab(), true)).toBe(true)
    expect(hasLabData(lab({ coa_url: "https://example.com/c.pdf", lab_tested_at: new Date("2026-09-01") }))).toBe(true)
  })
  it("a hand edit after an applied reading ends it; no numbers at all is never lab data", () => {
    expect(hasLabData(lab({ data_source: "manual" }), true)).toBe(false)
    expect(hasLabData(lab({ thc_percentage: null, data_source: "coa_ai" }))).toBe(false)
    expect(hasLabData(null)).toBe(false)
  })
})

describe("buildChecklist", () => {
  it("lab_data is not done for a draft whose only lab data is a link or typed numbers", () => {
    const linkOnly = buildChecklist(input({ lab: lab({ data_source: null, coa_url: "https://example.com/c.pdf" }) }))
    expect(item(linkOnly, "lab_data").done).toBe(false)
    expect(item(linkOnly, "lab_data").detail).toMatch(/do not count/)
    const typed = buildChecklist(input({ lab: lab({ data_source: "manual" }) }))
    expect(item(typed, "lab_data").done).toBe(false)
    expect(item(buildChecklist(input()), "lab_data").done).toBe(true)
  })

  it("has a photo item: done only with a thumbnail and alt text on every photo", () => {
    expect(item(buildChecklist(input({ thumbnail: null })), "photo").done).toBe(false)
    expect(item(buildChecklist(input({ thumbnail: "  " })), "photo").done).toBe(false)
    const alt = item(buildChecklist(input({ images: [{ alt: null }, { alt: " " }, { alt: "ok" }] })), "photo")
    expect(alt.done).toBe(false)
    expect(alt.detail).toMatch(/2 photos have no alt text/)
    const noPhoto = buildChecklist(input({ thumbnail: null }))
    expect(item(noPhoto, "publish").detail).toMatch(/Finish the items above/)
  })

  it("stock needs every size to have stock, not just one", () => {
    const one = buildChecklist(input({ variants: [{ title: "1/8", usd_price: 30, stock: "ok" }, { title: "1/4", usd_price: 55, stock: "none" }] }))
    expect(item(one, "stock").done).toBe(false)
    expect(item(one, "stock").detail).toMatch(/1\/4/)
    const noLevel = buildChecklist(input({ variants: [{ title: "1/8", usd_price: 30, stock: "ok" }, { title: "1/4", usd_price: 55, stock: "no_level" }] }))
    expect(item(noLevel, "stock").done).toBe(false)
    expect(item(noLevel, "stock").detail).toMatch(/no stock level/)
    expect(item(buildChecklist(input()), "stock").done).toBe(true)
    expect(item(buildChecklist(input({ variants: [] })), "stock").done).toBe(false)
  })

  it("a shared pool with one half-gram leaves every size without stock, and a size with no stock is named", () => {
    const pooled = buildChecklist(input({ variants: [{ title: "1/8", usd_price: 30, stock: "none" }, { title: "1/4", usd_price: 55, stock: "none" }] }))
    expect(item(pooled, "stock").done).toBe(false)
    expect(item(pooled, "stock").detail).toMatch(/^No stock yet: 1\/8, 1\/4/)
  })

  it("a size Medusa does not track has nothing to enter and counts as stocked", () => {
    expect(item(buildChecklist(input({ variants: [{ title: "1/8", usd_price: 30, stock: "not_managed" }] })), "stock").done).toBe(true)
  })

  it("the price and stock steps link to Pricing and Restock by file", () => {
    const items = buildChecklist(input())
    expect(item(items, "prices").link).toEqual(PRICING_LINK)
    expect(item(items, "stock").link).toEqual(RESTOCK_LINK)
    expect(PRICING_LINK.href).toBe("/app/price-lists")
    expect(RESTOCK_LINK.href).toBe("/app/restock")
    expect(item(items, "lab_data").link).toBeUndefined()
  })

  it("is ready to publish only when every item is done", () => {
    expect(item(buildChecklist(input()), "publish").detail).toMatch(/^Ready/)
    expect(item(buildChecklist(input({ lab: null })), "publish").detail).toMatch(/Finish the items above/)
  })
})

describe("audit gaps: the checklist asks what the health report flags", () => {
  it("has brand, category and sales channel steps that match the health flags", () => {
    const ok = buildChecklist(input())
    for (const key of ["brand", "category", "sales_channel"]) expect(item(ok, key).done).toBe(true)
    expect(item(buildChecklist(input({ brand: null })), "brand").done).toBe(false)
    expect(item(buildChecklist(input({ brand: "  " })), "brand").done).toBe(false)
    expect(item(buildChecklist(input({ category_count: 0 })), "category").done).toBe(false)
    expect(item(buildChecklist(input({ in_sales_channel: false })), "sales_channel").done).toBe(false)
    expect(item(buildChecklist(input({ in_sales_channel: null })), "sales_channel").done).toBe(true)
  })
  it("blocks Ready on a missing brand, category or channel", () => {
    expect(item(buildChecklist(input()), "publish").detail).toMatch(/^Ready/)
    for (const over of [{ brand: null }, { category_count: 0 }, { in_sales_channel: false }]) {
      expect(item(buildChecklist(input(over)), "publish").detail).toMatch(/^Finish/)
    }
  })
  it("names the editor that exists for alt text, and the pool that is too small", () => {
    const photo = item(buildChecklist(input({ images: [{ alt: null }] })), "photo")
    expect(photo.detail).toMatch(/Photo descriptions panel/)
    const stock = item(buildChecklist(input({ variants: [{ title: "1/8", usd_price: 30, stock: "ok" }, { title: "1 oz", usd_price: 200, stock: "short" }] })), "stock")
    expect(stock.done).toBe(false)
    expect(stock.detail).toMatch(/too small for: 1 oz/)
  })
})
