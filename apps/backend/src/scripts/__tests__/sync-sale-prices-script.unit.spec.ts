const syncSalePrices = jest.fn()
const assertImportAllowed = jest.fn()
jest.mock("../../lib/sale-prices", () => ({ syncSalePrices: (...a: unknown[]) => syncSalePrices(...a) }))
jest.mock("../../lib/convex-catalog-sync", () => ({
  assertImportAllowed: (...a: unknown[]) => assertImportAllowed(...a),
  resolveAllowReset: (v: string | undefined) => v === "true",
  resolveDryRun: (v: string | undefined, name: string) => {
    const t = (v ?? "").trim().toLowerCase()
    if (["", "false", "0"].includes(t)) return false
    if (["true", "1"].includes(t)) return true
    throw new Error(`${name} must be true, false, 1, 0 or unset`)
  },
}))

import syncSalePricesScript from "../sync-sale-prices"

const logger = { info: jest.fn(), warn: jest.fn() }
const container: any = { resolve: () => logger }
const result = {
  on_sale: 0, created: 0, updated: 0, removed: 0, unchanged: 0, ignored: 0,
  ignored_not_lower: 0, ignored_no_regular_price: 0, price_list_id: null, price_list_created: false, warnings: [],
}

describe("sync-sale-prices script guard", () => {
  const env = { ...process.env }
  beforeEach(() => {
    syncSalePrices.mockReset().mockResolvedValue(result)
    assertImportAllowed.mockReset().mockResolvedValue(undefined)
    delete process.env.SALE_PRICES_DRY_RUN
    delete process.env.IMPORT_ALLOW_RESET
  })
  afterAll(() => { process.env = env })

  it("checks the orders guard before writing", async () => {
    await syncSalePricesScript({ container } as any)
    expect(assertImportAllowed).toHaveBeenCalledWith(container, false)
    expect(syncSalePrices).toHaveBeenCalled()
  })

  it("passes IMPORT_ALLOW_RESET through", async () => {
    process.env.IMPORT_ALLOW_RESET = "true"
    await syncSalePricesScript({ container } as any)
    expect(assertImportAllowed).toHaveBeenCalledWith(container, true)
  })

  it("does not sync when the guard refuses", async () => {
    assertImportAllowed.mockRejectedValue(new Error("Refusing"))
    await expect(syncSalePricesScript({ container } as any)).rejects.toThrow("Refusing")
    expect(syncSalePrices).not.toHaveBeenCalled()
  })

  it("a dry run skips the guard", async () => {
    process.env.SALE_PRICES_DRY_RUN = "true"
    await syncSalePricesScript({ container } as any)
    expect(assertImportAllowed).not.toHaveBeenCalled()
    expect(syncSalePrices).toHaveBeenCalledWith(container, expect.objectContaining({ dryRun: true }))
  })

  it("a mistyped SALE_PRICES_DRY_RUN throws instead of writing", async () => {
    for (const v of ["yes", "ture", "on"]) {
      process.env.SALE_PRICES_DRY_RUN = v
      await expect(syncSalePricesScript({ container } as any)).rejects.toThrow(/SALE_PRICES_DRY_RUN/)
    }
    expect(syncSalePrices).not.toHaveBeenCalled()
    expect(assertImportAllowed).not.toHaveBeenCalled()
  })

  it("accepts 1 as a dry run", async () => {
    process.env.SALE_PRICES_DRY_RUN = "1"
    await syncSalePricesScript({ container } as any)
    expect(syncSalePrices).toHaveBeenCalledWith(container, expect.objectContaining({ dryRun: true }))
  })
})
