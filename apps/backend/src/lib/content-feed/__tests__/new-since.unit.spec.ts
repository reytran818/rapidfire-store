import { firstInStockAt, newSince, type StockMovement } from "../new-since"

const row = (over: Partial<StockMovement>): StockMovement => ({
  inventory_item_id: "iitem_a",
  reason: "restock_import",
  stocked_before: 0,
  reserved_before: 0,
  stocked_after: 10,
  reserved_after: 0,
  created_at: "2026-10-01T10:00:00.000Z",
  ...over,
})

describe("firstInStockAt", () => {
  it("is the first restock that took the product from nothing to something", () => {
    expect(firstInStockAt([row({})], { historyComplete: true })).toBe("2026-10-01T10:00:00.000Z")
  })

  it("is null when the ledger did not see the product's whole life (stock may have existed before it)", () => {
    expect(firstInStockAt([row({})], { historyComplete: false })).toBeNull()
  })

  it("ignores a sale, a cancel that frees a reservation and a later restock: the first date stands", () => {
    const rows = [
      row({ created_at: "2026-10-01T10:00:00.000Z" }),
      row({ reason: "order_reserved", stocked_before: 10, stocked_after: 10, reserved_after: 10, created_at: "2026-10-02T10:00:00.000Z" }),
      row({ reason: "order_canceled", stocked_before: 10, stocked_after: 10, reserved_before: 10, reserved_after: 0, created_at: "2026-10-03T10:00:00.000Z" }),
      row({ stocked_before: 0, stocked_after: 5, created_at: "2026-10-09T10:00:00.000Z" }),
    ]
    expect(firstInStockAt(rows, { historyComplete: true })).toBe("2026-10-01T10:00:00.000Z")
  })

  it("does not count stock freed by a canceled order or a return as an arrival", () => {
    const rows = [
      row({ reason: "order_canceled", stocked_before: 4, stocked_after: 4, reserved_before: 4, reserved_after: 0 }),
      row({ reason: "return_restock", stocked_before: 0, stocked_after: 1, created_at: "2026-10-04T10:00:00.000Z" }),
    ]
    expect(firstInStockAt(rows, { historyComplete: true })).toBeNull()
  })

  it("stock held by a reservation is not available, so it is not in stock yet", () => {
    const rows = [row({ stocked_after: 3, reserved_after: 3 })]
    expect(firstInStockAt(rows, { historyComplete: true })).toBeNull()
  })

  it("adds up every inventory item of the product: a second size arriving later is not the first", () => {
    const rows = [
      row({ inventory_item_id: "iitem_a", created_at: "2026-10-01T10:00:00.000Z" }),
      row({ inventory_item_id: "iitem_b", created_at: "2026-10-05T10:00:00.000Z" }),
    ]
    expect(firstInStockAt(rows, { historyComplete: true })).toBe("2026-10-01T10:00:00.000Z")
  })

  it("is null with no movement at all", () => {
    expect(firstInStockAt([], { historyComplete: true })).toBeNull()
  })

  it("orders the rows itself", () => {
    const rows = [row({ created_at: "2026-10-08T10:00:00.000Z" }), row({ created_at: "2026-10-02T10:00:00.000Z" })]
    expect(firstInStockAt(rows, { historyComplete: true })).toBe("2026-10-02T10:00:00.000Z")
  })
})

describe("newSince", () => {
  const base = { createdAt: "2026-10-01T00:00:00.000Z", publishedAt: "2026-10-02T00:00:00.000Z", firstInStockAt: "2026-10-03T00:00:00.000Z", ledgerStart: "2026-09-01T00:00:00.000Z" }

  it("is the later of publishing and first stock, when the whole life was recorded", () => {
    expect(newSince(base)).toEqual({ new_since: "2026-10-03T00:00:00.000Z", history_complete: true })
  })

  it("is the publish date when that is later than the first stock", () => {
    expect(newSince({ ...base, publishedAt: "2026-10-05T00:00:00.000Z" }).new_since).toBe("2026-10-05T00:00:00.000Z")
  })

  it("is unknown (null) for a product created before the ledger started: old stock is never called new", () => {
    expect(newSince({ ...base, ledgerStart: "2026-10-02T00:00:00.000Z" })).toEqual({ new_since: null, history_complete: false })
  })

  it("is unknown for an imported product, also when the ledger is older than the import: it was on sale in the old shop first", () => {
    expect(newSince({ ...base, publishedAt: "2026-06-18T00:00:00.000Z" })).toEqual({ new_since: null, history_complete: false })
  })

  it("is known for a product published the moment it was created", () => {
    expect(newSince({ ...base, publishedAt: base.createdAt })).toEqual({ new_since: "2026-10-03T00:00:00.000Z", history_complete: true })
  })

  it("is unknown without a ledger", () => {
    expect(newSince({ ...base, ledgerStart: null }).new_since).toBeNull()
  })

  it("is unknown for a product that was never published or never in stock", () => {
    expect(newSince({ ...base, publishedAt: null }).new_since).toBeNull()
    expect(newSince({ ...base, firstInStockAt: null }).new_since).toBeNull()
  })

  it("ignores a stamp that is not a date", () => {
    expect(newSince({ ...base, publishedAt: "yesterday" }).new_since).toBeNull()
  })
})
