import { GET } from "../route"

jest.mock("../../../../../lib/costing/profit-report", () => ({
  loadProfitReport: jest.fn(async () => ({
    profit: { revenue_cents: 1000, running: { va_cents: 500, other_cents: 200, total_cents: 700 }, net_profit_cents: 300, net_margin_percent: 30, incomplete: [] },
    cogs_breakdown: { materials_cents: 0, labour_cents: 0, bulk_cents: 0 },
    by_product: [],
    by_supplier: [],
    running_lines: [{ id: "op1", kind: "va", name: "Sam (VA)", basis: "monthly", cents: 500 }, { id: "op2", kind: "other", name: "Software", basis: "monthly", cents: 200 }],
  })),
}))
const mockRole = jest.fn()
jest.mock("../../../../../lib/staff/role-lookup", () => ({ roleOf: (...args: unknown[]) => mockRole(...args) }))

const run = async (role: string | null) => {
  mockRole.mockResolvedValue(role)
  const out: { json?: any; headers: Record<string, string> } = { headers: {} }
  const res = { setHeader: (k: string, v: string) => (out.headers[k] = v), json: (b: unknown) => (out.json = b) }
  await GET({ query: {}, scope: { resolve: () => ({}) }, auth_context: { actor_type: "user", actor_id: "user_1" } } as never, res as never)
  return out
}

describe("GET /admin/costs/profit", () => {
  it("shows people's pay lines and the split to the owner and the accountant", async () => {
    for (const role of ["owner", "accountant"]) {
      const out = await run(role)
      expect(out.json.pay_visible).toBe(true)
      expect(out.json.running_lines).toHaveLength(2)
      expect(out.json.profit.running).toEqual({ va_cents: 500, other_cents: 200, total_cents: 700 })
    }
  })

  it("gives the manager no running-cost total and no net figure for any range (a total can be differenced to one person's pay)", async () => {
    const out = await run("manager")
    expect(out.json.pay_visible).toBe(false)
    expect(out.json.running_lines).toEqual([])
    expect(out.json.profit.running).toEqual({ va_cents: null, other_cents: null, total_cents: null })
    expect(out.json.profit.net_profit_cents).toBeNull()
    expect(out.json.profit.net_margin_percent).toBeNull()
    expect(JSON.stringify(out.json)).not.toMatch(/700|\b300\b/)
    expect(JSON.stringify(out.json)).not.toContain("Sam")
  })

  it("is never cached", async () => {
    expect((await run("owner")).headers["Cache-Control"]).toBe("private, no-store")
  })
})
