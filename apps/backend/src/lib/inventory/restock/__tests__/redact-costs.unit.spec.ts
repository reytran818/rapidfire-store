import { redactRestockCosts } from "../redact-costs"

it("hides cost validation echoed by skipped rows in an apply result or saved replay", () => {
  const result = { applied: 1, skipped: [{ row: 2, reason: '\"19.12345\" is not a dollar amount (use digits and at most 4 decimals).' }] }
  const redacted = redactRestockCosts({ import: { applied: result } })
  expect(JSON.stringify(redacted)).not.toContain("19.12345")
  expect(redacted).toMatchObject({ import: { applied: { applied: 1, skipped: [{ row: 2, reason: expect.any(String) }] } } })
})

it("redacts costs echoed by stored preview validation errors as well as nested cost fields", () => {
  const row = {
    row: 2,
    input: { quantity: 4, cost: "19.12345", cost_unit: "private-unit", supplier: "Private supplier" },
    errors: ['"19.12345" is not a dollar amount (use digits and at most 4 decimals).'],
    warnings: [],
    cost: null,
  }
  const result = redactRestockCosts({ import: { plan: { rows: [row] } } })
  expect(JSON.stringify(result)).not.toMatch(/19\.12345|private-unit|Private supplier/)
  expect(result).toMatchObject({ import: { plan: { rows: [{ row: 2, input: { quantity: 4 }, errors: [expect.any(String)] }] } } })
  expect(row.input.cost).toBe("19.12345")
})

it("preserves stock-only errors and removes nested receipt and undo costs", () => {
  const value = { rows: [{ input: { quantity: -1 }, errors: ["Quantity cannot be negative."] }], cost: { kept: [{ value_micro: 99 }] }, changes: [{ delta: 4, cost: { total_micro: 50 } }] }
  expect(redactRestockCosts(value)).toEqual({ rows: value.rows, changes: [{ delta: 4 }] })
})
