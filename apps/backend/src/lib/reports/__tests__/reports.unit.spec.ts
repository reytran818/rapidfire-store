import { dailyCsv, methodsCsv, ordersCsv } from "../csv"
import { cachedOrderFacts, clearFactsCache, FACTS_SQL, loadOrderFacts, loadTesterSets, markTesters, methodOf } from "../facts"
import { resolveRange, SalesQuerySchema, shiftDay } from "../range"
import { countedInRange, daysBetween, divRound, markFirstOrders, summarize } from "../summarize"
import type { OrderFact, ReportParams } from "../types"

let n = 0
const order = (over: Partial<OrderFact> = {}): OrderFact => ({
  id: `order_${++n}`,
  number: String(1000 + n),
  placed_at: "2026-10-10T20:00:00.000Z",
  day: "2026-10-10",
  status: "pending",
  paid: true,
  total_cents: 10_000,
  refunded_cents: 0,
  captured_at: null,
  refunded_at: null,
  captures: [],
  refunds: [],
  refund_unknown: false,
  refund_state: "none",
  items_cents: 0,
  shipping_cents: 0,
  tax_cents: 0,
  store_credit_cents: 0,
  pm_discount_cents: 0,
  pm_fee_cents: 0,
  method: "cash_app",
  buyer_key: `c:${n}`,
  legacy: false,
  tester: false,
  first_order: true,
  promotion_discount_cents: 0,
  payment_discount_cents: 0,
  ...over,
})
const params: ReportParams = { from: "2026-10-09", to: "2026-10-11", include_legacy: true, exclude_testers: true }

describe("summarize: what counts as revenue", () => {
  it("counts paid, not-canceled orders only", () => {
    const facts = [
      order({ total_cents: 10_000 }),
      order({ total_cents: 5_050, status: "completed" }),
      order({ paid: false, total_cents: 7_000 }), // awaiting payment
      order({ status: "canceled", paid: true, total_cents: 3_000 }), // canceled after payment
      order({ status: "canceled", paid: false, total_cents: 2_000 }), // canceled before payment
    ]
    const s = summarize(facts, params)
    expect(s.counted).toMatchObject({ orders: 2, gross_cents: 15_050, revenue_cents: 15_050 })
    expect(s.unpaid).toMatchObject({ orders: 1, cents: 7_000, cash_app_orders: 1, cash_app_cents: 7_000 })
    expect(s.canceled.after_payment).toMatchObject({ orders: 1, cents: 3_000 })
    expect(s.canceled.before_payment).toEqual({ orders: 1, cents: 2_000 })
  })

  it("subtracts refunds from revenue and AOV, and never goes below zero", () => {
    const facts = [order({ total_cents: 10_000, refunded_cents: 2_500 }), order({ total_cents: 4_000, refunded_cents: 9_999 }), order({ total_cents: 6_000 })]
    const s = summarize(facts, params)
    expect(s.counted.gross_cents).toBe(20_000)
    expect(s.counted.refunded_cents).toBe(2_500 + 4_000)
    expect(s.counted.revenue_cents).toBe(13_500)
    expect(s.refunds).toEqual({ orders: 2, cents: 6_500, unknown_orders: 0, unknown_cents: 0 })
    expect(s.counted.aov_cents).toBe(4_500)
  })

  it("AOV rounds half up and is 0 with no orders", () => {
    expect(divRound(5, 2)).toBe(3)
    expect(divRound(4, 3)).toBe(1)
    expect(divRound(0, 0)).toBe(0)
    expect(summarize([], params).counted.aov_cents).toBe(0)
    const s = summarize([order({ total_cents: 1_001 }), order({ total_cents: 1_000 })], params)
    expect(s.counted.aov_cents).toBe(1_001) // 2001 / 2 = 1000.5 -> 1001
  })

  it("keeps only the days inside the range and fills empty days with zero", () => {
    const facts = [order({ day: "2026-10-08" }), order({ day: "2026-10-09", total_cents: 100 }), order({ day: "2026-10-11", total_cents: 300 }), order({ day: "2026-10-12" })]
    const s = summarize(facts, params)
    expect(s.days.map((d) => [d.day, d.orders, d.revenue_cents])).toEqual([
      ["2026-10-09", 1, 100],
      ["2026-10-10", 0, 0],
      ["2026-10-11", 1, 300],
    ])
    expect(s.counted.revenue_cents).toBe(400)
    expect(s.days.reduce((t, d) => t + d.revenue_cents, 0)).toBe(s.counted.revenue_cents)
  })

  it("rolls revenue up by payment method with shares that add to one", () => {
    const facts = [order({ method: "cash_app", total_cents: 6_000 }), order({ method: "crypto", total_cents: 3_000 }), order({ method: "card", total_cents: 1_000 })]
    const s = summarize(facts, params)
    expect(s.methods.map((m) => [m.method, m.revenue_cents])).toEqual([["cash_app", 6_000], ["crypto", 3_000], ["card", 1_000]])
    expect(s.methods.reduce((t, m) => t + m.share, 0)).toBeCloseTo(1)
  })

  it("separates imported history from the new store, and can leave it out", () => {
    const facts = [order({ legacy: true, total_cents: 4_000 }), order({ total_cents: 1_000 })]
    const all = summarize(facts, params)
    expect(all.by_origin.imported).toEqual({ orders: 1, cents: 4_000 })
    expect(all.by_origin.native).toEqual({ orders: 1, cents: 1_000 })
    const nativeOnly = summarize(facts, { ...params, include_legacy: false })
    expect(nativeOnly.counted.revenue_cents).toBe(1_000)
    expect(nativeOnly.excluded.imported).toBe(1)
  })

  it("excludes tester accounts by default and reports how many", () => {
    const facts = [order({ tester: true, total_cents: 9_900 }), order({ total_cents: 100 })]
    expect(summarize(facts, params).counted.revenue_cents).toBe(100)
    expect(summarize(facts, params).excluded.testers).toBe(1)
    expect(summarize(facts, { ...params, exclude_testers: false }).counted.revenue_cents).toBe(10_000)
  })

  it("splits new and repeat orders by each buyer's first counted order ever", () => {
    const facts = markFirstOrders([
      order({ id: "a1", buyer_key: "c:a", placed_at: "2026-09-01T10:00:00.000Z", day: "2026-09-01" }),
      order({ id: "a2", buyer_key: "c:a", placed_at: "2026-10-10T10:00:00.000Z" }),
      order({ id: "b1", buyer_key: "c:b", placed_at: "2026-10-10T11:00:00.000Z" }),
      order({ id: "u1", buyer_key: null, placed_at: "2026-10-10T12:00:00.000Z" }),
      // a canceled order is not a first order
      order({ id: "c0", buyer_key: "c:c", status: "canceled", placed_at: "2026-10-01T10:00:00.000Z", day: "2026-10-01" }),
      order({ id: "c1", buyer_key: "c:c", placed_at: "2026-10-10T13:00:00.000Z" }),
    ])
    expect(facts.find((f) => f.id === "a2")?.first_order).toBe(false)
    expect(facts.find((f) => f.id === "c1")?.first_order).toBe(true)
    const s = summarize(facts, params)
    expect(s.customers).toEqual({ new_orders: 2, repeat_orders: 1, unknown_orders: 1 })
  })

  it("countedInRange agrees with the summary", () => {
    const facts = [order(), order({ paid: false }), order({ status: "canceled" }), order({ legacy: true }), order({ tester: true })]
    expect(countedInRange(facts, params)).toHaveLength(summarize(facts, params).counted.orders)
  })
})

describe("helpers", () => {
  it("lists days inclusively across months and leap days", () => {
    expect(daysBetween("2028-02-27", "2028-03-01")).toEqual(["2028-02-27", "2028-02-28", "2028-02-29", "2028-03-01"])
  })
  it("resolves ranges: default 30 days, swaps reversed, clamps absurd lengths, ignores bad dates", () => {
    const now = Date.UTC(2026, 9, 11, 20, 0)
    expect(resolveRange({}, now)).toEqual({ from: "2026-09-12", to: "2026-10-11" })
    expect(resolveRange({ from: "2026-10-05", to: "2026-10-01" }, now)).toEqual({ from: "2026-10-01", to: "2026-10-05" })
    expect(resolveRange({ from: "2020-01-01", to: "2026-10-01" }, now).from).toBe(shiftDay("2026-10-01", -399))
    expect(resolveRange({ from: "2026-02-31", to: "nope" }, now).to).toBe("2026-10-11")
  })
  it("maps providers and imported method names", () => {
    expect(methodOf("pp_cashapp_default", null, false)).toBe("cash_app")
    expect(methodOf("pp_crypto_default", null, false)).toBe("crypto")
    expect(methodOf("pp_octopay_native", null, false)).toBe("card")
    expect(methodOf("pp_system_default", null, false)).toBe("other")
    expect(methodOf("pp_system_default", "cash_app", true)).toBe("cash_app")
    expect(methodOf(null, "crypto_transfer", true)).toBe("crypto")
    expect(methodOf(null, "cards", true)).toBe("card")
  })
})

describe("order facts SQL", () => {
  it("has no bare question mark (knex rewrites every ? to a numbered binding, which breaks the jsonb ? operator)", () => {
    expect(FACTS_SQL).not.toMatch(/\?/)
  })
  it("takes the ORIGINAL order total: returned items are already off current_order_total and their refund is subtracted separately", () => {
    expect(FACTS_SQL).toMatch(/original_order_total/)
  })
})

describe("a return that was refunded", () => {
  it("$100 order, $40 item returned and refunded: revenue is $60, AOV and the method split follow", () => {
    const facts = [order({ total_cents: 10_000, refunded_cents: 4_000, method: "crypto" })]
    const s = summarize(facts, params)
    expect(s.counted.revenue_cents).toBe(6_000)
    expect(s.counted.aov_cents).toBe(6_000)
    expect(s.methods[0]).toMatchObject({ method: "crypto", revenue_cents: 6_000 })
    expect(s.days.reduce((t, d) => t + d.revenue_cents, 0)).toBe(6_000)
  })
})

describe("staff-flagged testers", () => {
  it("marks orders of flagged customers and flagged orders, keeps the old app flag, and leaves the rest alone", () => {
    const facts = [
      order({ id: "a", buyer_key: "c:cus_1" }),
      order({ id: "b", buyer_key: "c:cus_2" }),
      order({ id: "c", buyer_key: "e:guest@example.com" }),
      order({ id: "d", buyer_key: "c:cus_3", tester: true }),
    ]
    const marked = markTesters(facts, { customerIds: new Set(["cus_1"]), orderIds: new Set(["c"]) })
    expect(marked.map((f) => f.tester)).toEqual([true, false, true, true])
    expect(summarize(marked, params).excluded.testers).toBe(3)
  })
  it("is a no-op when nothing is flagged", () => {
    const facts = [order()]
    expect(markTesters(facts, { customerIds: new Set(), orderIds: new Set() })).toBe(facts)
  })
})

describe("csv exports", () => {
  it("daily rows add up to the total row", () => {
    const csv = dailyCsv([order({ total_cents: 1_050 }), order({ total_cents: 2_000, day: "2026-10-11" })], params)
    const lines = csv.replace("﻿", "").trim().split("\r\n")
    expect(lines[0].startsWith("date,orders,revenue,")).toBe(true)
    expect(lines.at(-1)?.startsWith("total,2,30.50,")).toBe(true)
  })
  it("never lets a cell start a formula and carries no buyer identity", () => {
    const evil = order({ number: "=HYPERLINK(\"http://x\")", buyer_key: "e:someone@example.com" })
    const csv = ordersCsv([evil], params)
    expect(csv).toContain("'=HYPERLINK")
    expect(csv).not.toContain("someone@example.com")
  })
  it("method roll-up has a percent share", () => {
    expect(methodsCsv([order({ method: "crypto" })], params)).toContain("Crypto,1,100.00,100.0%")
  })
})


describe("incomplete tester exclusions", () => {
  it.each(["staff", "loyalty"])("rejects reports and clears the failed cache when %s lookup fails", async (source) => {
    clearFactsCache()
    let failed = true
    const raw = jest.fn(async () => ({ rows: [] }))
    const scope = {
      resolve: (key: string) => {
        if (key === "__pg_connection__") return { raw }
        if (key === source && failed) throw new Error("exclusion unavailable")
        if (key === "staff") return { listStaffFlags: async () => [] }
        if (key === "loyalty") return { listLoyaltyAccounts: async () => [] }
        throw new Error("unexpected dependency")
      },
    }
    await expect(loadTesterSets(scope as never)).rejects.toThrow("exclusion unavailable")
    await expect(cachedOrderFacts(scope as never)).rejects.toThrow("exclusion unavailable")
    failed = false
    await expect(cachedOrderFacts(scope as never)).resolves.toEqual([])
    expect(raw).toHaveBeenCalledTimes(2)
    clearFactsCache()
  })
})

describe("audit gaps: cancelled orders and refunds (F4)", () => {
  it("splits orders cancelled after payment into refunded and not refunded", () => {
    const facts = [
      order({ status: "canceled", total_cents: 3_000, refunded_cents: 3_000, refund_state: "full" }),
      order({ status: "canceled", total_cents: 2_000, refunded_cents: 500, refund_state: "partial" }),
      order({ status: "canceled", total_cents: 4_000 }),
    ]
    const c = summarize(facts, params).canceled.after_payment
    expect(c).toMatchObject({ orders: 3, cents: 9_000 })
    expect(c.refunded).toEqual({ orders: 1, cents: 3_000 })
    expect(c.partly_refunded).toEqual({ orders: 1, cents: 2_000, refunded_cents: 500, not_refunded_cents: 1_500 })
    expect(c.not_refunded_cents).toBe(5_500)
    expect(c.refunded.cents + c.partly_refunded.cents + c.not_refunded.cents).toBe(c.cents)
    expect(c.refunded.orders + c.partly_refunded.orders + c.not_refunded.orders).toBe(c.orders)
    expect(c.refunded.cents + c.partly_refunded.refunded_cents + c.not_refunded_cents).toBe(c.cents)
    expect(c.not_refunded).toEqual({ orders: 1, cents: 4_000 })
  })
  it.each(["placed", "cash"] as const)("reconciles cancellation buckets and money for every refund extent on %s", (basis) => {
    for (const total of [0, 1, 2_000]) {
      for (const back of [0, 1, 500, 2_000, 3_000]) {
        const c = summarize([order({ status: "canceled", total_cents: total, refunded_cents: back })], { ...params, basis }).canceled.after_payment
        expect(c.refunded.orders + c.partly_refunded.orders + c.not_refunded.orders).toBe(1)
        expect(c.refunded.cents + c.partly_refunded.cents + c.not_refunded.cents).toBe(total)
        expect(c.not_refunded_cents).toBe(Math.max(0, total - back))
        expect(c.refunded.cents + c.partly_refunded.refunded_cents + c.not_refunded_cents).toBe(total)
      }
    }
  })

  it("never reports more refunded than the order total", () => {
    const c = summarize([order({ status: "canceled", total_cents: 1_000, refunded_cents: 1_500 })], params).canceled.after_payment
    expect(c.refunded.cents).toBe(1_000)
  })
})

describe("audit gaps: excluded counts and labels (F8)", () => {
  it("counts excluded testers and imports per day", () => {
    const facts = [order({ tester: true }), order({ tester: true, day: "2026-10-11" }), order({ legacy: true })]
    const s = summarize(facts, { ...params, include_legacy: false })
    const d10 = s.days.find((d) => d.day === "2026-10-10")!
    expect(d10).toMatchObject({ excluded_testers: 1, excluded_imported: 1 })
    expect(s.days.find((d) => d.day === "2026-10-11")!.excluded_testers).toBe(1)
  })
  it.each(["placed", "cash"] as const)("never counts excluded drafts on the %s basis", (basis) => {
    const facts = [order({ status: "draft", tester: true }), order({ status: "draft", legacy: true }), order({ status: "draft", tester: true, legacy: true })]
    const s = summarize(facts, { ...params, basis, include_legacy: false })
    expect(s.excluded).toEqual({ testers: 0, imported: 0 })
    expect(s.days.every((d) => d.excluded_testers === 0 && d.excluded_imported === 0)).toBe(true)
  })

  it("books cash exclusions once on the earliest in-range event, falling back to placement", () => {
    const facts = [
      order({ tester: true, day: "2026-09-01", captures: [{ at: "old", day: "2026-09-01", cents: 100 }], refunds: [{ at: "later", day: "2026-10-11", cents: 20 }, { at: "first", day: "2026-10-09", cents: 20 }] }),
      order({ legacy: true, day: "2026-09-01", captures: [{ at: "old", day: "2026-09-01", cents: 100 }, { at: "new", day: "2026-10-10", cents: 10 }] }),
      order({ tester: true, captures: [{ at: "future", day: "2026-11-01", cents: 100 }] }),
      order({ legacy: true, tester: true }),
    ]
    const options = { ...params, basis: "cash" as const, include_legacy: false }
    const s = summarize(facts, options)
    expect(s.excluded).toEqual({ testers: 2, imported: 2 })
    expect(s.days.map((d) => [d.excluded_testers, d.excluded_imported])).toEqual([[1, 0], [1, 2], [0, 0]])
    const lines = dailyCsv(facts, options).replace("\ufeff", "").trim().split("\r\n").map((r) => r.split(","))
    for (const column of ["excluded_testers", "excluded_imported"]) {
      const i = lines[0].indexOf(column)
      expect(lines.slice(1, -1).reduce((sum, r) => sum + Number(r[i]), 0)).toBe(Number(lines.at(-1)![i]))
    }
  })

  it("daily CSV carries the excluded columns and a revenue definition", () => {
    const csv = dailyCsv([order({ tester: true })], params, "x")
    const [head, first] = csv.split("\n")
    expect(head).toContain("excluded_testers,excluded_imported,basis,revenue_definition,generated_at")
    expect(csv).toContain("order total incl. shipping and tax less refunds")
    expect(first.length).toBeGreaterThan(0)
  })
})

describe("audit gaps: fresh facts (F7)", () => {
  it("the sales query takes fresh=1 and defaults to the cache", () => {
    expect(SalesQuerySchema.parse({ fresh: "1" }).fresh).toBe(true)
    expect(SalesQuerySchema.parse({}).fresh).toBe(false)
    expect(SalesQuerySchema.safeParse({ fresh: "maybe" }).success).toBe(false)
  })
})

describe("deal costs: promotion and payment-method discounts", () => {
  const discounted = [
    order({ day: "2026-10-09", total_cents: 9_000, promotion_discount_cents: 1_000, payment_discount_cents: 450 }),
    order({ day: "2026-10-10", total_cents: 5_000, promotion_discount_cents: 250 }),
    order({ day: "2026-10-10", total_cents: 4_000, payment_discount_cents: 100 }),
    // not counted: unpaid, canceled, outside the range
    order({ day: "2026-10-10", paid: false, promotion_discount_cents: 9_999 }),
    order({ day: "2026-10-10", status: "canceled", payment_discount_cents: 9_999 }),
    order({ day: "2026-09-01", promotion_discount_cents: 9_999 }),
  ]
  it("sums line-item adjustments and the payment-method discount of COUNTED orders in total", () => {
    const s = summarize(discounted, params)
    expect(s.counted).toMatchObject({ promotion_discount_cents: 1_250, payment_discount_cents: 550, discount_cents: 1_800 })
  })
  it("the facts query reads line-item adjustments and the payment-method credit line at the order's current version", () => {
    expect(FACTS_SQL).toMatch(/order_line_item_adjustment/)
    expect(FACTS_SQL).toMatch(/payment_method_discount/)
    expect(FACTS_SQL).toMatch(/promotion_discount/)
    expect(FACTS_SQL).not.toMatch(/\?/)
  })
  it("loadOrderFacts converts the query's dollars to cents", async () => {
    const row = { id: "o1", display_id: 1, custom_display_id: null, created_at: "2026-10-10T20:00:00Z", status: "pending", customer_id: "cus_1", email: "a@example.com", legacy: false, total: "90.00", collection_paid: true, provider_id: "pp_crypto_default", refunded: "0", tester: false, promotion_discount: "10.5", payment_discount: "4.5" }
    const facts = await loadOrderFacts({ raw: async () => ({ rows: [row] }) } as never)
    expect(facts[0]).toMatchObject({ promotion_discount_cents: 1_050, payment_discount_cents: 450 })
  })
})
