import { getHttpResponseFromError } from "@medusajs/framework/http"
import { assertBulkAverageUnmoved, assertWholeRun, expectationHolds, expectationOf } from "../average-guard"
import { shouldHideRun } from "../make-units"

const mockAverages = jest.fn()
jest.mock("../store", () => ({ loadAverages: (...a: unknown[]) => mockAverages(...a) }))

const dbWith = (expectBulk: unknown) => ({ raw: jest.fn(async () => ({ rows: expectBulk === undefined ? [] : [{ expect_bulk: expectBulk }] })) })

describe("expectation of the bulk average", () => {
  it("holds only while the average is the one the price was computed from", () => {
    const e = expectationOf("item_b", { value_micro: 50, units: 10 })
    expect(expectationHolds(e, { value_micro: 50, units: 10 })).toBe(true)
    expect(expectationHolds(e, { value_micro: 60, units: 20 })).toBe(false)
    expect(expectationHolds(e, null)).toBe(false)
    expect(expectationHolds(expectationOf("item_b", null), null)).toBe(true)
    expect(expectationHolds(expectationOf("item_b", null), { value_micro: 1, units: 1 })).toBe(false)
  })
})

describe("assertBulkAverageUnmoved (runs inside the stock locks)", () => {
  beforeEach(() => mockAverages.mockReset())

  it("refuses the apply when a receipt moved the bulk average after the price was fixed", async () => {
    mockAverages.mockResolvedValue(new Map([["item_b", { value_micro: 70, units: 20 }]]))
    await expect(assertBulkAverageUnmoved(dbWith({ item_id: "item_b", value_micro: 50, units: 10 }) as never, "imp_1")).rejects.toThrow(/Nothing was changed/)
    // the average is read FOR UPDATE so a receipt cannot land after the check
    expect(mockAverages).toHaveBeenCalledWith(expect.anything(), ["item_b"], true)
  })

  it("refuses an import whose Make units run was hidden (refused or failed), without reading the average", async () => {
    const db = { raw: jest.fn(async (..._a: unknown[]) => ({ rows: [{ expect_bulk: { item_id: "item_b", none: true }, deleted_at: "2026-10-17" }] })) }
    await expect(assertBulkAverageUnmoved(db as never, "imp_1")).rejects.toThrow(/refused or failed/)
    expect(mockAverages).not.toHaveBeenCalled()
    expect(String(db.raw.mock.calls[0][0])).not.toMatch(/deleted_at is null/)
  })

  it("passes when the average is unchanged, and for imports that are not Make units runs", async () => {
    mockAverages.mockResolvedValue(new Map([["item_b", { value_micro: 50, units: 10, last_receipt_id: null, last_supplier: null }]]))
    await expect(assertBulkAverageUnmoved(dbWith({ item_id: "item_b", value_micro: 50, units: 10 }) as never, "imp_1")).resolves.toBe(true)
    await expect(assertBulkAverageUnmoved(dbWith(undefined) as never, "imp_2")).resolves.toBe(false)
    expect(mockAverages).toHaveBeenCalledTimes(1)
  })
})

describe("a failed Make units apply", () => {
  it("hides the run only when the import never applied; an applied or unreadable import keeps it", () => {
    expect(shouldHideRun("previewed")).toBe(true)
    expect(shouldHideRun("applied")).toBe(false)
    expect(shouldHideRun("rolled_back")).toBe(false)
    expect(shouldHideRun(null)).toBe(false)
  })
})

it("tells staff why nothing was changed: Medusa replaces the text of some error types", async () => {
  mockAverages.mockResolvedValue(new Map([["item_b", { value_micro: 70, units: 20 }]]))
  const refusals = [
    () => assertWholeRun([{ reason: "Only 3 g can be removed now." }]),
    () => assertBulkAverageUnmoved(dbWith({ item_id: "item_b", value_micro: 50, units: 10 }) as never, "imp_1"),
  ]
  for (const refusal of refusals) {
    const error = await (async () => refusal())().catch((e: unknown) => e)
    expect(getHttpResponseFromError(error as never)).toMatchObject({ statusCode: 400, body: { message: expect.stringContaining("Nothing was changed") } })
  }
})
