import {
  ORDERS_PAGE_SIZE,
  ORDER_LIST_FIELDS,
  lineQuantity,
  loadOrdersView,
  orderPageOffset,
  orderPageWindow,
  parseOrdersPage,
} from "../order-paging"

describe("parseOrdersPage (the ?page= query)", () => {
  it("reads a positive whole number and falls back to page 1 for anything else", () => {
    expect(parseOrdersPage(undefined)).toBe(1)
    expect(parseOrdersPage("")).toBe(1)
    expect(parseOrdersPage("3")).toBe(3)
    expect(parseOrdersPage("012")).toBe(12)
    expect(parseOrdersPage("0")).toBe(1)
    expect(parseOrdersPage("-2")).toBe(1)
    expect(parseOrdersPage("1.5")).toBe(1)
    expect(parseOrdersPage("abc")).toBe(1)
    expect(parseOrdersPage("99999999999999")).toBe(1)
  })

  it("takes the first value when the parameter is repeated", () => {
    expect(parseOrdersPage(["4", "2"])).toBe(4)
    expect(parseOrdersPage([])).toBe(1)
  })
})

describe("orderPageOffset", () => {
  it("skips the orders of the earlier pages", () => {
    expect(orderPageOffset(1, 10)).toBe(0)
    expect(orderPageOffset(3, 10)).toBe(20)
  })
})

describe("orderPageWindow", () => {
  it("uses 10 orders per page", () => {
    expect(ORDERS_PAGE_SIZE).toBe(10)
  })

  it("shows one empty page when there are no orders", () => {
    expect(orderPageWindow({ requested: 1, total: 0 })).toEqual({
      page: 1,
      pages: 1,
      offset: 0,
      from: 0,
      to: 0,
      total: 0,
      hasPrevious: false,
      hasNext: false,
    })
  })

  it("reports the first page of a longer list", () => {
    expect(orderPageWindow({ requested: 1, total: 25 })).toEqual({
      page: 1,
      pages: 3,
      offset: 0,
      from: 1,
      to: 10,
      total: 25,
      hasPrevious: false,
      hasNext: true,
    })
  })

  it("reports a middle page and the partial last page", () => {
    expect(orderPageWindow({ requested: 2, total: 25 })).toMatchObject({ page: 2, offset: 10, from: 11, to: 20, hasPrevious: true, hasNext: true })
    expect(orderPageWindow({ requested: 3, total: 25 })).toMatchObject({ page: 3, offset: 20, from: 21, to: 25, hasPrevious: true, hasNext: false })
  })

  it("treats a list of exactly one page as one page", () => {
    expect(orderPageWindow({ requested: 1, total: 10 })).toMatchObject({ pages: 1, from: 1, to: 10, hasNext: false })
  })

  it("moves a page past the end (an old link after orders were removed) to the last page", () => {
    expect(orderPageWindow({ requested: 9, total: 25 })).toMatchObject({ page: 3, offset: 20, from: 21, to: 25 })
  })
})

describe("ORDER_LIST_FIELDS (the order list request)", () => {
  const fields = ORDER_LIST_FIELDS.split(",")

  it("asks for every order and item field the order list renders", () => {
    // OrderOverview, OrderCard, the dashboard summary and ReorderButton read these and nothing more.
    for (const field of ["id", "display_id", "created_at", "total", "currency_code"]) {
      expect(fields).toContain(`+${field}`)
    }
    for (const field of ["*items"]) {
      expect(fields).toContain(field)
    }
  })

  it("does not expand the variant, the product or the metadata of each order line", () => {
    expect(fields).not.toContain("*items.variant")
    expect(fields).not.toContain("*items.product")
    expect(fields.some((f) => f.includes("metadata"))).toBe(false)
    expect(fields.some((f) => f.includes("variant") || f.includes("product"))).toBe(false)
  })
})

describe("lineQuantity", () => {
  it("reads quantity, then detail.quantity, never NaN", () => {
    expect(lineQuantity({ quantity: 3 })).toBe(3)
    expect(lineQuantity({ quantity: null, detail: { quantity: 2 } })).toBe(2)
    expect(lineQuantity({})).toBe(0)
    expect(lineQuantity({ quantity: undefined, detail: null })).toBe(0)
  })
})

describe("ORDER_LIST_FIELDS keeps the route defaults", () => {
  it("adds plain order fields with + so the default field set is not replaced, and loads the line detail", () => {
    const fields = ORDER_LIST_FIELDS.split(",")
    for (const f of fields.filter((f) => !f.startsWith("*"))) {
      expect(f.startsWith("+")).toBe(true)
    }
    expect(fields).toContain("*items.detail")
  })
})

describe("loadOrdersView (the orders page)", () => {
  const ok = (count: number, tag = "o") => ({ ok: true as const, orders: [tag], count })

  it("returns the requested page", async () => {
    const view = await loadOrdersView<string>(2, async () => ok(25))
    expect(view).toMatchObject({ kind: "ok", paging: { page: 2, pages: 3 } })
  })

  it("re-reads the last page when the requested page is past the end", async () => {
    const calls: number[] = []
    const view = await loadOrdersView<string>(9, async (p) => {
      calls.push(p)
      return ok(25, `page${p}`)
    })
    expect(calls).toEqual([9, 3])
    expect(view).toMatchObject({ kind: "ok", orders: ["page3"], paging: { page: 3, from: 21, to: 25 } })
  })

  it("reports an expired sign-in as signed-out, not as a load error", async () => {
    expect(await loadOrdersView(1, async () => ({ ok: false, unauthorized: true }))).toEqual({ kind: "signed-out" })
  })

  it("reports another failure as error, also when only the clamped re-read fails", async () => {
    expect(await loadOrdersView(1, async () => ({ ok: false, unauthorized: false }))).toEqual({ kind: "error" })
    const view = await loadOrdersView(9, async (p) => (p === 9 ? ok(25) : { ok: false, unauthorized: false }))
    expect(view).toEqual({ kind: "error" })
  })
})
