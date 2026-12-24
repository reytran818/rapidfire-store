import { matchRoute, requiredPermissions } from "../../../../../lib/staff/route-policy"
import { roleCan, ROLES } from "../../../../../lib/staff/roles"

const can: Record<string, boolean> = {}
jest.mock("../../../../../lib/costing/access", () => ({ callerCan: async (_req: unknown, p: string) => can[p] === true }))
const buildOverview = jest.fn(async (_scope: unknown, _q: unknown, access: { seesCost: boolean; seesPay: boolean }) => ({ access }))
jest.mock("../../../../../lib/reports/overview-build", () => {
  const actual = jest.requireActual("../../../../../lib/reports/overview-build")
  return { ...actual, buildOverview: (...a: unknown[]) => (buildOverview as any)(...a) }
})

import { GET } from "../route"

const call = async () => {
  const res: any = { headers: {} as Record<string, string>, setHeader(k: string, v: string) { this.headers[k] = v }, json(b: unknown) { this.body = b } }
  await GET({ query: { period: "this_month" }, scope: {} } as never, res)
  return res
}

describe("GET /admin/reports/overview", () => {
  beforeEach(() => { for (const k of Object.keys(can)) delete can[k]; buildOverview.mockClear() })

  it("asks for no cost data when the caller lacks costs.view, even with costs.pay_view", async () => {
    can["costs.pay_view"] = true
    const res = await call()
    expect(res.body.access).toEqual({ seesCost: false, seesPay: false })
    expect(res.headers["Cache-Control"]).toBe("private, no-store")
  })

  it("adds profit for costs.view and running costs only with costs.pay_view too", async () => {
    can["costs.view"] = true
    expect((await call()).body.access).toEqual({ seesCost: true, seesPay: false })
    can["costs.pay_view"] = true
    expect((await call()).body.access).toEqual({ seesCost: true, seesPay: true })
  })

  it("is a reports.view route: owner, manager and accountant read it, other staff roles do not", () => {
    const policy = matchRoute("GET", "/admin/reports/overview")
    expect(requiredPermissions(policy, undefined)).toEqual(["reports.view"])
    const allowed = ROLES.filter((r) => requiredPermissions(policy, undefined).every((p) => roleCan(r, p)))
    for (const role of ["owner", "manager", "accountant"]) expect(allowed).toContain(role)
    for (const role of ["fulfilment", "support", "desk", "catalog", "marketing", "growth", "content"]) expect(allowed).not.toContain(role)
  })
})
