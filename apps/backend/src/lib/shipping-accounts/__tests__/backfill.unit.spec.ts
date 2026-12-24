import { parseBackfillCsv, planBackfill } from "../backfill"

describe("parseBackfillCsv", () => {
  it("reads order and account columns, by number or id and by title or id", () => {
    const parsed = parseBackfillCsv("order,account\r\n1042,Main UPS\r\norder_01ABC,shpacc_01X\r\n#1043, Main UPS \r\n")
    expect(parsed.errors).toEqual([])
    expect(parsed.rows).toEqual([
      { line: 2, order: { display_id: 1042 }, account: "Main UPS" },
      { line: 3, order: { id: "order_01ABC" }, account: "shpacc_01X" },
      { line: 4, order: { display_id: 1043 }, account: "Main UPS" },
    ])
  })

  it("accepts header aliases and refuses a file without both columns", () => {
    expect(parseBackfillCsv("order_number,shipping_account\n7,A\n").rows).toHaveLength(1)
    expect(parseBackfillCsv("order,carrier\n7,A\n").errors[0]).toMatch(/account/)
  })

  it("reports blank or malformed cells by spreadsheet line and never guesses", () => {
    const parsed = parseBackfillCsv("order,account\n7,\n,A\n0x1,A\n\n")
    expect(parsed.rows).toEqual([])
    expect(parsed.errors).toEqual([
      "Line 2: account: empty.",
      "Line 3: order: empty.",
      "Line 4: order: not an order number or order id.",
    ])
  })

  it("refuses the same order twice in one file", () => {
    const parsed = parseBackfillCsv("order,account\n7,A\n7,B\n")
    expect(parsed.errors).toEqual(["Line 3: order: the same order is already on line 2."])
  })
})

describe("planBackfill", () => {
  const accounts = [
    { id: "shpacc_1", title: "Main UPS", status: "active" },
    { id: "shpacc_2", title: "Old FedEx", status: "retired" },
  ]
  const orders = [
    { id: "order_1", display_id: 1042 },
    { id: "order_2", display_id: 1043 },
    { id: "order_3", display_id: 1044 },
    { id: "order_4", display_id: 1045 },
  ]
  const current = { order_2: "shpacc_1", order_3: "shpacc_2" }

  it("links unassigned orders, skips identical ones and refuses conflicts", () => {
    const plan = planBackfill(
      [
        { line: 2, order: { display_id: 1042 }, account: "main ups" },
        { line: 3, order: { id: "order_2" }, account: "shpacc_1" },
        { line: 4, order: { display_id: 1044 }, account: "Main UPS" },
        { line: 5, order: { display_id: 9999 }, account: "Main UPS" },
        { line: 6, order: { display_id: 1045 }, account: "Nobody" },
      ],
      { accounts, orders, current }
    )
    expect(plan.link).toEqual([{ line: 2, order_id: "order_1", display_id: 1042, account_id: "shpacc_1" }])
    expect(plan.unchanged).toEqual([{ line: 3, order_id: "order_2", account_id: "shpacc_1" }])
    expect(plan.problems).toEqual([
      "Line 4: order: already on another shipping account. Change it on the order page instead.",
      "Line 5: order: no such order.",
      "Line 6: account: no such shipping account.",
    ])
  })

  it("allows retired accounts for history (backfill records what happened)", () => {
    const plan = planBackfill([{ line: 2, order: { display_id: 1042 }, account: "Old FedEx" }], { accounts, orders, current: {} })
    expect(plan.link).toHaveLength(1)
  })
})

// Review finding 7: the same order named once by number and once by id is one order; both lines are refused.
describe("planBackfill aliases", () => {
  it("refuses two lines that resolve to the same order, before anything is written", () => {
    const parsed = parseBackfillCsv("order,account\n1042,Alpha\norder_01ABCDEF,Bravo\n")
    expect(parsed.errors).toEqual([])
    const plan = planBackfill(parsed.rows, {
      accounts: [{ id: "acc_a", title: "Alpha", status: "active" }, { id: "acc_b", title: "Bravo", status: "active" }],
      orders: [{ id: "order_01ABCDEF", display_id: 1042 }],
      current: {},
    })
    expect(plan.link).toEqual([])
    expect(plan.problems).toEqual([expect.stringMatching(/Line 3: order: the same order is also on line 2/)])
  })
})
