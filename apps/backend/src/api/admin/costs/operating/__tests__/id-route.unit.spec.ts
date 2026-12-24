import { DELETE, PUT } from "../[id]/route"

const removeOperating = jest.fn(async () => undefined)
const replaceOperating = jest.fn(async () => undefined)
jest.mock("../../../../../lib/costing/mutations", () => ({
  operatingKind: jest.fn(async () => "other"),
  removeOperating: (...a: unknown[]) => (removeOperating as any)(...a),
  replaceOperating: (...a: unknown[]) => (replaceOperating as any)(...a),
}))
jest.mock("../../../../../lib/inventory/settle", () => ({ dbOf: () => ({}) }))
const mockRole = jest.fn()
jest.mock("../../../../../lib/staff/role-lookup", () => ({ roleOf: (...args: unknown[]) => mockRole(...args) }))

const call = async (handler: any, role: string, body?: unknown) => {
  mockRole.mockResolvedValue(role)
  const out: { json?: any } = {}
  await handler({ body, params: { id: "op2" }, scope: {}, auth_context: { actor_type: "user", actor_id: "user_1" } }, { json: (b: unknown) => (out.json = b) })
  return out
}
const other = { kind: "other", name: "Software", basis: "monthly", amount: "50", start_date: "2026-10-01" }

describe("/admin/costs/operating/:id", () => {
  it("a caller who cannot see pay cannot change or remove ANY entry, even a non-pay one (else they could isolate the pay)", async () => {
    await expect(call(DELETE, "manager")).rejects.toThrow(/owner or the accountant/)
    await expect(call(PUT, "manager", other)).rejects.toThrow(/owner or the accountant/)
    expect(removeOperating).not.toHaveBeenCalled()
    expect(replaceOperating).not.toHaveBeenCalled()
  })

  it("the owner and the accountant can", async () => {
    expect((await call(DELETE, "owner")).json.deleted).toBe(true)
    expect((await call(PUT, "accountant", other)).json.id).toBe("op2")
  })
})
