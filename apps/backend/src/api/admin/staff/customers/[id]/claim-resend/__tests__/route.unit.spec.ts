import { POST } from "../route"
import { GET as getStatus } from "../../claim-status/route"
import { resendClaimEmail } from "../../../../../../../lib/email/claim-resend"
import { loadClaimStatus } from "../../../../../../../lib/email/claim-status"
import { matchRoute } from "../../../../../../../lib/staff/route-policy"
import { roleCan } from "../../../../../../../lib/staff/roles"

jest.mock("../../../../../../../lib/email/claim-resend", () => ({ resendClaimEmail: jest.fn() }))
jest.mock("../../../../../../../lib/email/claim-status", () => ({ loadClaimStatus: jest.fn() }))

const status = { customer_id: "cus_1", state: "unclaimed", email_masked: "p***@e***.com", throttled: false }
const response = () => {
  const res: Record<string, jest.Mock | Record<string, unknown>> = { locals: {} }
  res.json = jest.fn()
  res.setHeader = jest.fn()
  res.status = jest.fn(() => res)
  return res as unknown as { json: jest.Mock; status: jest.Mock; setHeader: jest.Mock; locals: Record<string, unknown> }
}
const call = (id = "cus_1") => ({ params: { id }, scope: {} }) as never

describe("POST /admin/staff/customers/:id/claim-resend", () => {
  beforeEach(() => (resendClaimEmail as jest.Mock).mockReset())

  it("answers 200 sent", async () => {
    ;(resendClaimEmail as jest.Mock).mockResolvedValue({ result: "sent", status })
    const res = response()
    await POST(call(), res as never)
    expect(res.json).toHaveBeenCalledWith({ status: "sent", claim_status: status })
    expect(res.locals.staffAudit).toMatchObject({ action: "customers.claim_resent", targetId: "cus_1" })
  })

  it("answers 429 when throttled", async () => {
    ;(resendClaimEmail as jest.Mock).mockResolvedValue({ result: "throttled", status: { ...status, throttled: true } })
    const res = response()
    await POST(call(), res as never)
    expect(res.status).toHaveBeenCalledWith(429)
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ status: "throttled" }))
  })

  it("answers 502 when nothing could be sent", async () => {
    ;(resendClaimEmail as jest.Mock).mockResolvedValue({ result: "not_sent", status, reason: "EMAIL_PROVIDER=none" })
    const res = response()
    await POST(call(), res as never)
    expect(res.status).toHaveBeenCalledWith(502)
  })

  it("refuses a claimed or ordinary account with a plain message", async () => {
    ;(resendClaimEmail as jest.Mock).mockResolvedValue({ result: "not_unclaimed", status: { ...status, state: "claimed" } })
    await expect(POST(call(), response() as never)).rejects.toThrow(/already claimed/)
  })

  it("is 404 for an unknown or malformed id", async () => {
    ;(resendClaimEmail as jest.Mock).mockResolvedValue({ result: "not_found" })
    await expect(POST(call(), response() as never)).rejects.toThrow(/not found/i)
    await expect(POST(call("bad id!"), response() as never)).rejects.toThrow(/not found/i)
    expect(resendClaimEmail).toHaveBeenCalledTimes(1)
  })
})

describe("GET /admin/staff/customers/:id/claim-status", () => {
  it("returns the status, never the full address", async () => {
    ;(loadClaimStatus as jest.Mock).mockResolvedValue({ status, email: "pat@example.com" })
    const res = response()
    await getStatus(call(), res as never)
    expect(res.json).toHaveBeenCalledWith({ claim_status: status })
    expect(JSON.stringify(res.json.mock.calls[0][0])).not.toContain("pat@example.com")
  })

  it("is 404 for an unknown customer", async () => {
    ;(loadClaimStatus as jest.Mock).mockResolvedValue(null)
    await expect(getStatus(call(), response() as never)).rejects.toThrow(/not found/i)
  })
})

describe("route policy for the order desk routes", () => {
  it("status is customers.view, resend is owner or manager only", () => {
    expect(matchRoute("GET", "/admin/staff/customers/cus_1/claim-status").permission).toBe("customers.view")
    const resend = matchRoute("POST", "/admin/staff/customers/cus_1/claim-resend")
    expect(resend.permission).toBe("customers.export")
    for (const role of ["owner", "manager"] as const) expect(roleCan(role, "customers.export")).toBe(true)
    for (const role of ["support", "fulfilment", "accountant", "integration"] as const) expect(roleCan(role, "customers.export")).toBe(false)
  })

  it("a GET on the resend route and other methods are not opened by these entries", () => {
    expect(matchRoute("GET", "/admin/staff/customers/cus_1/claim-resend").permission).toBe("staff.manage")
    expect(matchRoute("DELETE", "/admin/staff/customers/cus_1/buy-again").permission).toBe("staff.manage")
  })

  it("the email log is readable with customers.view while its retry stays a write", () => {
    expect(matchRoute("GET", "/admin/email/log").permission).toBe("customers.view")
    expect(matchRoute("POST", "/admin/email/log/n_1/retry").permission).toBe("admin.write")
    expect(roleCan("support", "customers.view")).toBe(true)
    expect(roleCan("support", "admin.write")).toBe(false)
  })
})
