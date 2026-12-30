import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { DEALS_MODULE } from "../../../modules/deals"
import { attachSizeComparisons, pricedForEveryone, resetSizeComparisonReports } from "../size-comparison-read"

const plain = { min_quantity: null, max_quantity: null }

describe("pricedForEveryone", () => {
  const row = (prices: unknown[]) => ({ id: "v", price_set: { prices } }) as never
  it("accepts unconditional and region-only prices", () => {
    expect(pricedForEveryone(row([{ ...plain }, { ...plain, price_rules: [{ attribute: "region_id" }] }]))).toBe(true)
  })
  it("refuses a customer group price list, a customer price and unknown attributes", () => {
    const groupList = { status: "active", price_list_rules: [{ attribute: "customer.groups.id" }] }
    expect(pricedForEveryone(row([{ ...plain }, { ...plain, price_list: groupList }]))).toBe(false)
    expect(pricedForEveryone(row([{ ...plain, price_rules: [{ attribute: "customer_id" }] }]))).toBe(false)
    expect(pricedForEveryone(row([{ ...plain, price_rules: [{ attribute: "something_new" }] }]))).toBe(false)
  })
  it("ignores a draft price list and refuses quantity tiers and no prices", () => {
    const draft = { status: "draft", price_list_rules: [{ attribute: "customer.groups.id" }] }
    expect(pricedForEveryone(row([{ ...plain, price_list: draft }]))).toBe(true)
    expect(pricedForEveryone(row([{ min_quantity: 2, max_quantity: null }]))).toBe(false)
    expect(pricedForEveryone(row([]))).toBe(false)
  })
})

describe("attachSizeComparisons failure logging", () => {
  beforeEach(resetSizeComparisonReports)
  const product = () =>
    ({ metadata: { unit: "g" }, variants: [{ id: "a" }, { id: "b" }] }) as never

  function scopeWith(fail: unknown) {
    const warn = jest.fn()
    const scope = {
      resolve: (key: string) => {
        if (key === DEALS_MODULE) return { getSizeComparison: async () => ({ enabled: true, minimum_cents: 100 }) }
        if (key === ContainerRegistrationKeys.QUERY) return { graph: async () => { throw fail } }
        if (key === ContainerRegistrationKeys.LOGGER) return { warn }
        throw new Error(key)
      },
    }
    return { scope: scope as never, warn }
  }

  it("logs one line per cause per process and still returns", async () => {
    const { scope, warn } = scopeWith(Object.assign(new Error("secret detail"), { code: "ECONNRESET" }))
    const p = product() as { size_comparisons?: unknown }
    await attachSizeComparisons(scope, p as never)
    await attachSizeComparisons(scope, product())
    expect(p.size_comparisons).toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][0]).not.toContain("secret detail")
  })

  it("logs a different cause separately", async () => {
    const a = scopeWith(Object.assign(new Error("x"), { code: "A" }))
    const b = scopeWith(Object.assign(new Error("x"), { code: "B" }))
    await attachSizeComparisons(a.scope, product())
    await attachSizeComparisons(b.scope, product())
    expect(a.warn).toHaveBeenCalledTimes(1)
    expect(b.warn).toHaveBeenCalledTimes(1)
  })
})
