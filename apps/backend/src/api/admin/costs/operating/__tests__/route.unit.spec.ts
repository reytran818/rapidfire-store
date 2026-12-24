import { GET, POST } from "../route"

const entries = [
  { id: "op1", kind: "va", name: "Sam (VA)", basis: "monthly", amount: 300_000_000_000, hours_per_week: null, start_date: "2026-01-01", end_date: null },
  { id: "op2", kind: "other", name: "Software", basis: "monthly", amount: 5_000_000_000, hours_per_week: null, start_date: "2026-01-01", end_date: null },
]
jest.mock("../../../../../lib/costing/profit-report", () => ({ loadOperatingCosts: jest.fn(async () => entries) }))
const insertOperating = jest.fn(async () => "opcost_1")
jest.mock("../../../../../lib/costing/mutations", () => ({ insertOperating: (...a: unknown[]) => (insertOperating as any)(...a) }))
jest.mock("../../../../../lib/inventory/settle", () => ({ dbOf: () => ({}) }))
const mockRole = jest.fn()
jest.mock("../../../../../lib/staff/role-lookup", () => ({ roleOf: (...args: unknown[]) => mockRole(...args) }))

const call = async (handler: any, role: string, body?: unknown) => {
  mockRole.mockResolvedValue(role)
  const out: { status: number; json?: any } = { status: 200 }
  const res: any = { setHeader: () => undefined, status: (c: number) => ((out.status = c), res), json: (b: unknown) => (out.json = b) }
  await handler({ body, query: {}, scope: {}, auth_context: { actor_type: "user", actor_id: "user_1" } }, res)
  return out
}
const va = { kind: "va", name: "Alex", basis: "monthly", amount: "2500", start_date: "2026-10-01" }

describe("/admin/costs/operating", () => {
  it("the owner and the accountant see people's pay; the manager gets neither entries nor a total", async () => {
    expect((await call(GET, "owner")).json.entries.map((e: any) => e.name)).toEqual(["Sam (VA)", "Software"])
    expect((await call(GET, "accountant")).json.pay_visible).toBe(true)
    const manager = await call(GET, "manager")
    expect(manager.json.pay_visible).toBe(false)
    // total minus the listed other entries must not reveal the pay: the manager gets the total and no entries at all
    expect(manager.json.entries).toEqual([])
    expect(JSON.stringify(manager.json)).not.toContain("Sam")
    // and no total either: a total can be differenced to the pay
    expect(manager.json.total_30_days_cents).toBeNull()
    expect((await call(GET, "owner")).json.total_30_days_cents).toBeGreaterThan(0)
  })

  it("only someone who may see pay can record a person's pay", async () => {
    await expect(call(POST, "manager", va)).rejects.toThrow(/Only the owner/)
    expect(insertOperating).not.toHaveBeenCalled()
    const ok = await call(POST, "owner", va)
    expect(ok.status).toBe(201)
    expect(insertOperating).toHaveBeenCalledWith({}, expect.objectContaining({ kind: "va", name: "Alex", amount: 250_000_000_000 }))
  })

  it("the manager may record an ordinary running cost", async () => {
    const ok = await call(POST, "manager", { kind: "other", name: "Rent", basis: "monthly", amount: "800", start_date: "2026-10-01" })
    expect(ok.status).toBe(201)
  })

  it("refuses a percentage that is not a percentage and an hourly person with no hours", async () => {
    await expect(call(POST, "owner", { kind: "other", name: "Fees", basis: "percent_of_sales", amount: "150", start_date: "2026-10-01" })).rejects.toThrow(/percentage/)
    await expect(call(POST, "owner", { ...va, basis: "hourly" })).rejects.toThrow(/hours per week/)
  })
})
