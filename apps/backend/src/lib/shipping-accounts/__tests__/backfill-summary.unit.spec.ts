import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import run from "../../../scripts/backfill-shipping-accounts"

// Review shipping-accounts-5 finding 2: the completion summary must tell saved assignments apart from repaired links,
// and list every pending repair by line number and a fixed category (never a cell).

const assignOrder = jest.fn()
jest.mock("../service", () => ({
  loadAccounts: jest.fn(async () => [{ id: "shpacc_1", title: "Main UPS", status: "active" }]),
  loadCurrentRows: jest.fn(async () => []),
  rehashDigests: jest.fn(),
  assignOrder: (...a: unknown[]) => assignOrder(...a),
}))

async function runScript(csv: string) {
  const dir = mkdtempSync(join(tmpdir(), "rf-backfill-"))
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

describe("backfill summary separates saved assignments from repaired links", () => {
  beforeEach(() => assignOrder.mockReset())

  it("a saved assignment whose links failed is counted as pending repair, by line and category", async () => {
    assignOrder.mockImplementation(async (_c: unknown, input: { order_id: string }) => ({ unchanged: false, links: input.order_id === "order_2" ? "needs_repair" : "ok" }))
    const lines = await runScript("order,account\n1042,Main UPS\n1043,Main UPS\n")
    const text = lines.join("\n")
    expect(text).toMatch(/Line 3: saved, links pending repair \(link_write_failed\)\./)
    expect(text).not.toMatch(/Line 2: saved, links pending/)
    expect(lines[lines.length - 1]).toBe("[shipping-backfill] DONE: saved=2 links_ok=1 links_pending=1 refused=0")
    expect(text).not.toMatch(/Main UPS|1042|1043/)
  })

  it("an unchanged row that still needed repair is reported too", async () => {
    assignOrder.mockResolvedValue({ unchanged: true, links: "needs_repair" })
    const lines = await runScript("order,account\n1042,Main UPS\n")
    expect(lines.join("\n")).toMatch(/Line 2: saved, links pending repair \(link_write_failed\)\./)
    expect(lines[lines.length - 1]).toBe("[shipping-backfill] DONE: saved=0 links_ok=0 links_pending=1 refused=0")
  })
})
