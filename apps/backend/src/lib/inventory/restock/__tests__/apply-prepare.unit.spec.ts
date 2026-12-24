import { prepareApply, setRowWarnings, type ApplyPlan } from "../service"

const plan: ApplyPlan = {
  import_id: "stkimp_1",
  location_id: "sloc_1",
  changes: [{ inventory_item_id: "i1", location_id: "sloc_1", sku: "s", label: "L", rows: [2], before: 3, after: 8, delta: 5 }],
  skipped: [],
  warnings: [],
}
const scope = { resolve: () => undefined as never }
const input = { import_id: "stkimp_1", rows: [2], actor_id: "u" }

describe("prepareApply claims the import last", () => {
  it("claims after the ledger flush, in that order", async () => {
    const calls: string[] = []
    await prepareApply(scope, input, {
      plan: async () => plan,
      status: async () => "previewed",
      flush: async () => void calls.push("flush"),
      claim: async () => void calls.push("claim"),
    })
    expect(calls).toEqual(["flush", "claim"])
  })

  it("a failing ledger flush leaves the import unclaimed (so it is not stuck as applied)", async () => {
    const claim = jest.fn()
    await expect(
      prepareApply(scope, input, {
        plan: async () => plan,
        status: async () => "previewed",
        flush: async () => {
          throw new Error("ledger down")
        },
        claim,
      })
    ).rejects.toThrow("ledger down")
    expect(claim).not.toHaveBeenCalled()
  })

  it("refuses an import that is not previewed, and an empty plan, without claiming", async () => {
    const claim = jest.fn()
    await expect(prepareApply(scope, input, { plan: async () => plan, status: async () => "applied", flush: jest.fn(), claim })).rejects.toThrow(/already applied/)
    await expect(prepareApply(scope, input, { plan: async () => ({ ...plan, changes: [] }), status: async () => "previewed", flush: jest.fn(), claim })).rejects.toThrow(/Nothing to apply/)
    expect(claim).not.toHaveBeenCalled()
  })
})

describe("setRowWarnings", () => {
  const live = (over = {}) => ({ row: 2, status: "ok", sku: "s", before: 4, after: 10, input: { mode: "set" }, ...over })
  it("warns when a set row's live stock moved since the preview", () => {
    const w = setRowWarnings([{ row: 2, before: 6 }], [live()])
    expect(w).toHaveLength(1)
    expect(w[0].message).toMatch(/6 then, 4 now/)
  })
  it("is quiet when nothing moved, and for add rows (they keep the sale)", () => {
    expect(setRowWarnings([{ row: 2, before: 4 }], [live()])).toEqual([])
    expect(setRowWarnings([{ row: 2, before: 6 }], [live({ input: { mode: "add" } })])).toEqual([])
  })
})
