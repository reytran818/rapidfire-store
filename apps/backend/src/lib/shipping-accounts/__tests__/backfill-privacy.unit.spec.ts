import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import run from "../../../scripts/backfill-shipping-accounts"
import { parseBackfillCsv, planBackfill } from "../backfill"

// Review shipping-accounts-4 finding 3: a staff CSV can hold contact data in the wrong column (an email under "order",
// a phone under "account"). No message, problem or log line may repeat a cell: line number, field and category only.

jest.mock("../service", () => ({
  loadAccounts: jest.fn(async () => [{ id: "shpacc_1", title: "Main UPS", status: "active" }]),
  loadCurrentRows: jest.fn(async () => []),
  rehashDigests: jest.fn(),
  assignOrder: jest.fn(async () => {
    throw new Error("Order buyer.two@example.com could not be written for 555-010-0002")
  }),
}))

const CONTACT = ["buyer.one@example.com", "555-010-0001", "buyer.two@example.com", "555-010-0002", "12 Example Street", "Jane Example"]
const leaks = (text: string) => CONTACT.filter((c) => text.includes(c))

describe("backfill messages never carry cell contents", () => {
  it("parse errors name the line and field only", () => {
    const parsed = parseBackfillCsv(
      "order,account\nbuyer.one@example.com,Main UPS\n1042,\n,555-010-0001\n12 Example Street,Jane Example\n1043,A\n1043,B\n"
    )
    expect(parsed.errors.length).toBeGreaterThanOrEqual(4)
    expect(leaks(parsed.errors.join("\n"))).toEqual([])
    expect(parsed.errors[0]).toMatch(/^Line 2: order: /)
  })

  it("plan problems name the line and field only", () => {
    const plan = planBackfill(
      [
        { line: 2, order: { display_id: 1042 }, account: "buyer.one@example.com" },
        { line: 3, order: { display_id: 1043 }, account: "555-010-0001" },
      ],
      { accounts: [{ id: "shpacc_1", title: "Main UPS", status: "active" }], orders: [{ id: "order_1", display_id: 1042 }, { id: "order_2", display_id: 1043 }], current: {} }
    )
    expect(plan.problems).toEqual(["Line 2: account: no such shipping account.", "Line 3: account: no such shipping account."])
  })

  it("the script prints no cell and no raw write error, in a dry run or a write", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rf-backfill-"))
    const bad = join(dir, "bad.csv")
    writeFileSync(bad, "order,account\nbuyer.one@example.com,Main UPS\n1042,555-010-0001\n")
    const good = join(dir, "good.csv")
    writeFileSync(good, "order,account\n1042,Main UPS\n")
    const query = { graph: async () => ({ data: [{ id: "order_1", display_id: 1042 }] }) }
    const container = { resolve: (k: string) => (k === ContainerRegistrationKeys.QUERY ? query : undefined) }
    const lines: string[] = []
    const spies = [jest.spyOn(console, "log"), jest.spyOn(console, "error"), jest.spyOn(console, "warn")]
    for (const s of spies) s.mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" ")))
    try {
      await expect(run({ container, args: [`--file=${bad}`] } as never)).rejects.toThrow()
      await run({ container, args: [`--file=${good}`, "--confirm"] } as never)
    } finally {
      for (const s of spies) s.mockRestore()
    }
    expect(lines.length).toBeGreaterThan(0)
    expect(leaks(lines.join("\n"))).toEqual([])
    expect(lines.join("\n")).toMatch(/Line 2: refused \(/)
  })
})
