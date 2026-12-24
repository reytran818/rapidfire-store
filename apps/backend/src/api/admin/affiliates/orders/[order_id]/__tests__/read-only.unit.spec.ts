import { GET, POST } from "../route"
import { affiliateService } from "../../../../../../lib/affiliate/service"
import { reconcileOrder } from "../../../../../../lib/affiliate/referrals"
import { matchRoute, requiredPermissions } from "../../../../../../lib/staff/route-policy"
import { roleCan } from "../../../../../../lib/staff/roles"

jest.mock("../../../../../../lib/affiliate/service", () => ({ affiliateService: jest.fn() }))
jest.mock("../../../../../../lib/affiliate/referrals", () => ({ reconcileOrder: jest.fn(async () => null) }))
jest.mock("../../../../../../lib/affiliate/views", () => ({ referralView: (r: unknown) => r }))

const req = { scope: {}, params: { order_id: "order_example" } } as never
const res = () => ({ json: jest.fn() })

beforeEach(() => {
  jest.clearAllMocks()
  ;(affiliateService as jest.Mock).mockReturnValue({
    listAffiliateReferrals: async () => [{ id: "ref_1", affiliate_id: "aff_1", code_id: "code_1", code_key: "x" }],
    listAffiliates: async () => [{ id: "aff_1", name: "A", status: "active" }],
    listAffiliateCodes: async () => [{ code: "X" }],
  })
})

describe("affiliate order referral route", () => {
  it("GET never reconciles, so a read-only role cannot write ledger rows", async () => {
    const response = res()
    await GET(req, response as never)
    expect(reconcileOrder).not.toHaveBeenCalled()
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ code: "X" }))
  })
  it("POST reconciles and needs affiliates.manage (not held by the accountant)", async () => {
    await POST(req, res() as never)
    expect(reconcileOrder).toHaveBeenCalledWith(expect.anything(), "order_example")
    const need = requiredPermissions(matchRoute("POST", "/admin/affiliates/orders/order_example"), {})
    expect(need).toContain("affiliates.manage")
    expect(need.every((p) => roleCan("accountant", p, "read_only"))).toBe(false)
    expect(need.every((p) => roleCan("manager", p, "read_only"))).toBe(true)
  })
})
