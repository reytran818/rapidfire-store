import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import run from "../../../scripts/backfill-shipping-accounts"

// Review shipping-accounts-6 finding 1: rerunning the same CSV after a backfill saved the assignment but failed its
// link write must repair those links. Entries already saved (plan.unchanged) go through the same idempotent repair as
// new ones, their real outcomes are counted, and every line still pending is listed (line and category, never a cell).

const assignOrder = jest.fn()
const currentRows = jest.fn()
jest.mock("../service", () => ({
  loadAccounts: jest.fn(async () => [{ id: "shpacc_1", title: "Main UPS", status: "active" }]),
  loadCurrentRows: (...a: unknown[]) => currentRows(...a),
  rehashDigests: jest.fn(),
  assignOrder: (...a: unknown[]) => assignOrder(...a),
}))

async function runScript(csv: string) {
  const dir = mkdtempSync(join(tmpdir(), "rf-backfill-retry-"))
  const file = join(dir, "orders.csv")
  writeFileSync(file, csv)
  const query = { graph: async () => ({ data: [{ id: "order_1", display_id: 1042 }, { id: "order_2", display_id: 1043 }] }) }
  const container = { resolve: (k: string) => (k === ContainerRegistrationKeys.QUERY ? query : undefined) }
  const lines: string[] = []
  const spy = jest.spyOn(console, "log").mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" ")))
  try {
    await run({ container, args: [`--file=${file}`, "--confirm"] } as never)
  } finally {
    spy.mockRestore()
  }
  return lines
}

describe("a CSV retry repairs the links of assignments it already saved", () => {
  beforeEach(() => {
    assignOrder.mockReset()
    currentRows.mockReset()
  })

  it("an existing assignment whose links are pending is repaired and still listed when the repair fails", async () => {
    currentRows.mockResolvedValue([{ order_id: "order_1", account_id: "shpacc_1" }])
    assignOrder.mockResolvedValue({ unchanged: true, links: "needs_repair" })
    const lines = await runScript("order,account\n1042,Main UPS\n")
    expect(assignOrder).toHaveBeenCalledTimes(1)
    expect(assignOrder.mock.calls[0][1]).toMatchObject({ order_id: "order_1", account_id: "shpacc_1", source: "backfill" })
    const text = lines.join("\n")
    expect(text).toMatch(/Line 2: saved, links pending repair \(link_write_failed\)\./)
    expect(lines[lines.length - 1]).toBe("[shipping-backfill] DONE: saved=0 links_ok=0 links_pending=1 refused=0")
    expect(text).not.toMatch(/Main UPS|1042/)
  })

  it("an existing assignment whose repair now succeeds counts as links_ok, beside a new row", async () => {
    currentRows.mockResolvedValue([{ order_id: "order_1", account_id: "shpacc_1" }])
    assignOrder.mockImplementation(async (_c: unknown, input: { order_id: string }) => ({ unchanged: input.order_id === "order_1", links: "ok" }))
    const lines = await runScript("order,account\n1042,Main UPS\n1043,Main UPS\n")
    expect(assignOrder.mock.calls.map((c) => (c[1] as { order_id: string }).order_id).sort()).toEqual(["order_1", "order_2"])
    expect(lines[lines.length - 1]).toBe("[shipping-backfill] DONE: saved=1 links_ok=2 links_pending=0 refused=0")
  })
})
