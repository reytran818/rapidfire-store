import { POST as resendClaimRoute } from "../../../api/admin/staff/customers/[id]/claim-resend/route"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { issueResetToken, sendAccountLinkEmail } from "../account-emails"
import { resendClaimEmail } from "../claim-resend"
import { deriveClaimStatus, loadClaimStatus, type ClaimStatusInput } from "../claim-status"
import { listEmailLog } from "../log"

jest.mock("../account-emails", () => ({ issueResetToken: jest.fn(), sendAccountLinkEmail: jest.fn() }))

const NOW = Date.parse("2026-10-17T12:00:00.000Z")
const minutesAgo = (m: number) => NOW - m * 60_000

const base = (over: Partial<ClaimStatusInput> = {}): ClaimStatusInput => ({
  customerId: "cus_1",
  email: "pat.example@example.com",
  verifiedImport: true,
  hasLogin: true,
  unclaimedIdentity: true,
  claimedViaSocial: false,
  inviteSentAt: null,
  recentAccountEmailTimes: [],
  lastClaimNotificationAt: null,
  lastAccountNotificationAt: null,
  now: NOW,
  ...over,
})

describe("deriveClaimStatus", () => {
  it("is unclaimed for a verified import that never set a password, and can be resent", () => {
    const s = deriveClaimStatus(base())
    expect(s).toMatchObject({ state: "unclaimed", throttled: false, can_resend: true, last_claim_sent_at: null, emails_last_hour: 0 })
  })

  it("is claimed once a password was set or a social login claimed it", () => {
    expect(deriveClaimStatus(base({ unclaimedIdentity: false })).state).toBe("claimed")
    expect(deriveClaimStatus(base({ claimedViaSocial: true })).state).toBe("claimed")
    expect(deriveClaimStatus(base({ unclaimedIdentity: false })).can_resend).toBe(false)
  })

  it("is not_imported for an ordinary account and no_login without an emailpass login", () => {
    expect(deriveClaimStatus(base({ verifiedImport: false })).state).toBe("not_imported")
    expect(deriveClaimStatus(base({ hasLogin: false })).state).toBe("no_login")
  })

  it("reports the latest claim email from our bookkeeping or the log, whichever is newer", () => {
    const fromInvite = deriveClaimStatus(base({ inviteSentAt: new Date(minutesAgo(90)).toISOString(), lastClaimNotificationAt: minutesAgo(300) }))
    expect(fromInvite.last_claim_sent_at).toBe(new Date(minutesAgo(90)).toISOString())
    const fromLog = deriveClaimStatus(base({ inviteSentAt: new Date(minutesAgo(900)).toISOString(), lastClaimNotificationAt: minutesAgo(20) }))
    expect(fromLog.last_claim_sent_at).toBe(new Date(minutesAgo(20)).toISOString())
  })

  it("reports the last account email even when it was a plain reset", () => {
    const s = deriveClaimStatus(base({ lastClaimNotificationAt: minutesAgo(500), lastAccountNotificationAt: minutesAgo(5) }))
    expect(s.last_claim_sent_at).toBe(new Date(minutesAgo(500)).toISOString())
    expect(s.last_account_email_at).toBe(new Date(minutesAgo(5)).toISOString())
  })

  it("is throttled at 3 account emails in the last hour and says when the oldest ages out", () => {
    const s = deriveClaimStatus(base({ recentAccountEmailTimes: [minutesAgo(50), minutesAgo(20), minutesAgo(5)] }))
    expect(s).toMatchObject({ throttled: true, can_resend: false, emails_last_hour: 3, throttle_limit: 3 })
    expect(s.throttle_clears_at).toBe(new Date(minutesAgo(50) + 3_600_000).toISOString())
  })

  it("is not throttled at 2, and ignores emails older than an hour", () => {
    expect(deriveClaimStatus(base({ recentAccountEmailTimes: [minutesAgo(50), minutesAgo(20)] })).throttled).toBe(false)
    const old = deriveClaimStatus(base({ recentAccountEmailTimes: [minutesAgo(61), minutesAgo(70), minutesAgo(80), minutesAgo(5)] }))
    expect(old).toMatchObject({ throttled: false, emails_last_hour: 1, throttle_clears_at: null })
  })

  it("masks the address and never carries the full email or a name", () => {
    const text = JSON.stringify(deriveClaimStatus(base()))
    expect(text).not.toContain("pat.example@example.com")
    expect(text).toContain("***")
  })
})

type Dict = Record<string, unknown>
function fakeContainer(opts: {
  customer?: Dict | null
  identity?: Dict | null
  hour?: Dict[]
  latestClaim?: Dict[]
  latestAny?: Dict[]
}) {
  const customer = opts.customer === undefined
    ? {
        id: "cus_1",
        email: "Pat@Example.com",
        first_name: "Pat",
        metadata: { legacy_user_id: "u1" },
        loyalty_account: { id: "loy_1", legacy_user_id: "u1", customer_id: "cus_1" },
      }
    : opts.customer
  const identity = opts.identity === undefined
    ? {
        entity_id: "pat@example.com",
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-01-01T00:00:00.000Z",
        auth_identity_id: "au_1",
        auth_identity: { id: "au_1", app_metadata: { customer_id: "cus_1" } },
      }
    : opts.identity
  const graph = jest.fn(async ({ entity }: { entity: string }) => ({
    data: entity === "customer" ? (customer ? [customer] : []) : identity ? [identity] : [],
  }))
  let call = 0
  const listNotifications = jest.fn(async () => {
    const answers = [opts.hour ?? [], opts.latestClaim ?? [], opts.latestAny ?? []]
    return answers[call++ % 3]
  })
  const locking = { execute: jest.fn(async (_key: string, job: () => Promise<unknown>) => job()) }
  const container = {
    resolve: (key: string) => {
      if (key === ContainerRegistrationKeys.QUERY) return { graph }
      if (key === Modules.NOTIFICATION) return { listNotifications }
      if (key === Modules.LOCKING) return locking
      throw new Error(`unexpected ${key}`)
    },
  }
  return { container: container as never, graph, listNotifications, locking }
}

describe("loadClaimStatus", () => {
  it.each([0, 1, 2])("fails the read when notification lookup %s rejects instead of claiming resend is available", async failed => {
    const { container, listNotifications } = fakeContainer({ hour: [
      { created_at: new Date(minutesAgo(10)) },
      { created_at: new Date(minutesAgo(20)) },
      { created_at: new Date(minutesAgo(30)) },
    ] })
    listNotifications.mockReset().mockImplementation(async () => [])
    for (let i = 0; i < failed; i++) listNotifications.mockResolvedValueOnce([])
    listNotifications.mockRejectedValueOnce(new Error("history unavailable"))
    await expect(loadClaimStatus(container, "cus_1", NOW)).rejects.toThrow("history unavailable")
  })

  it("returns null for an unknown customer", async () => {
    expect(await loadClaimStatus(fakeContainer({ customer: null }).container, "cus_none", NOW)).toBeNull()
  })

  it("reads an unclaimed verified import with its throttle state", async () => {
    const { container } = fakeContainer({
      hour: [{ created_at: new Date(minutesAgo(10)) }],
      latestClaim: [{ created_at: new Date(minutesAgo(10)) }],
      latestAny: [{ created_at: new Date(minutesAgo(10)) }],
    })
    const loaded = await loadClaimStatus(container, "cus_1", NOW)
    expect(loaded?.status).toMatchObject({ state: "unclaimed", emails_last_hour: 1, throttled: false })
    expect(loaded?.status.last_claim_sent_at).toBe(new Date(minutesAgo(10)).toISOString())
  })

  it("is claimed when the provider identity was updated after creation", async () => {
    const { container } = fakeContainer({
      identity: {
        entity_id: "pat@example.com",
        created_at: "2026-01-01T00:00:00.000Z",
        updated_at: "2026-02-01T00:00:00.000Z",
        auth_identity: { id: "au_1", app_metadata: { customer_id: "cus_1" } },
      },
    })
    expect((await loadClaimStatus(container, "cus_1", NOW))?.status.state).toBe("claimed")
  })

  it("does not trust an identity that belongs to another customer", async () => {
    const { container } = fakeContainer({
      identity: { entity_id: "pat@example.com", created_at: "2026-01-01", updated_at: "2026-01-01", auth_identity: { id: "au_9", app_metadata: { customer_id: "cus_other" } } },
    })
    expect((await loadClaimStatus(container, "cus_1", NOW))?.status.state).toBe("no_login")
  })

  it("is not_imported when the loyalty link does not prove the import", async () => {
    const { container } = fakeContainer({
      customer: { id: "cus_1", email: "pat@example.com", metadata: { legacy_user_id: "u1" }, loyalty_account: null },
    })
    expect((await loadClaimStatus(container, "cus_1", NOW))?.status.state).toBe("not_imported")
  })
})

describe("resendClaimEmail", () => {
  beforeEach(() => {
    ;(issueResetToken as jest.Mock).mockReset().mockResolvedValue("tok_secret")
    ;(sendAccountLinkEmail as jest.Mock).mockReset().mockResolvedValue({ status: "sent", kind: "claim" })
  })

  it("issues a fresh token and sends a claim email to the address on file, under a per-customer lock", async () => {
    const { container, locking } = fakeContainer({})
    const out = await resendClaimEmail(container, "cus_1", { now: NOW, config: {} as never })
    expect(out.result).toBe("sent")
    expect(locking.execute).toHaveBeenCalledWith("claim-resend:cus_1", expect.any(Function), expect.anything())
    expect(issueResetToken).toHaveBeenCalledWith(expect.anything(), "Pat@Example.com", "customer")
    expect(sendAccountLinkEmail).toHaveBeenCalledWith(
      expect.anything(),
      { email: "Pat@Example.com", token: "tok_secret", actor: "customer", kind: "claim", trigger: "staff.claim_resend" },
      expect.anything()
    )
    expect(JSON.stringify(out)).not.toContain("tok_secret")
  })

  it.each([0, 1, 2])("keeps a confirmed send and its route audit when refresh lookup %s fails", async failed => {
    const { container, listNotifications } = fakeContainer({})
    listNotifications.mockReset().mockResolvedValue([])
    for (let i = 0; i < 3 + failed; i++) listNotifications.mockResolvedValueOnce([])
    listNotifications.mockRejectedValueOnce(new Error("history unavailable"))
    const res = { locals: {}, setHeader: jest.fn(), json: jest.fn() }

    await resendClaimRoute({ params: { id: "cus_1" }, scope: container } as never, res as never)

    expect(sendAccountLinkEmail).toHaveBeenCalledTimes(1)
    // Unknown status conveys no affirmative resend permission or stale throttle facts.
    expect(res.json).toHaveBeenCalledWith({ status: "sent", claim_status: null })
    expect(res.locals).toMatchObject({ staffAudit: {
      action: "customers.claim_resent", targetId: "cus_1", summary: "claim email resend: sent",
    } })
  })

  it("still refuses to send when the initial history lookup fails", async () => {
    const { container, listNotifications } = fakeContainer({})
    listNotifications.mockRejectedValueOnce(new Error("history unavailable"))
    await expect(resendClaimEmail(container, "cus_1", { now: NOW, config: {} as never })).rejects.toThrow("history unavailable")
    expect(issueResetToken).not.toHaveBeenCalled()
    expect(sendAccountLinkEmail).not.toHaveBeenCalled()
  })

  it("refuses an unknown customer without issuing a token", async () => {
    expect((await resendClaimEmail(fakeContainer({ customer: null }).container, "cus_x", { now: NOW, config: {} as never })).result).toBe("not_found")
    expect(issueResetToken).not.toHaveBeenCalled()
  })

  it("refuses a customer who already claimed the account", async () => {
    const { container } = fakeContainer({
      identity: { entity_id: "pat@example.com", created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-03-01T00:00:00.000Z", auth_identity: { id: "au", app_metadata: { customer_id: "cus_1" } } },
    })
    expect((await resendClaimEmail(container, "cus_1", { now: NOW, config: {} as never })).result).toBe("not_unclaimed")
    expect(issueResetToken).not.toHaveBeenCalled()
    expect(sendAccountLinkEmail).not.toHaveBeenCalled()
  })

  it("stops at the hourly limit before minting a token", async () => {
    const { container } = fakeContainer({ hour: [{ created_at: new Date(minutesAgo(50)) }, { created_at: new Date(minutesAgo(30)) }, { created_at: new Date(minutesAgo(1)) }] })
    const out = await resendClaimEmail(container, "cus_1", { now: NOW, config: {} as never })
    expect(out.result).toBe("throttled")
    expect(issueResetToken).not.toHaveBeenCalled()
    expect(sendAccountLinkEmail).not.toHaveBeenCalled()
  })

  it("reports throttled when the sender's own limiter refuses", async () => {
    ;(sendAccountLinkEmail as jest.Mock).mockResolvedValue({ status: "skipped", reason: "throttled", kind: "claim" })
    expect((await resendClaimEmail(fakeContainer({}).container, "cus_1", { now: NOW, config: {} as never })).result).toBe("throttled")
  })

  it("reports not_sent with the reason when email is off or fails", async () => {
    ;(sendAccountLinkEmail as jest.Mock).mockResolvedValue({ status: "skipped", reason: "EMAIL_PROVIDER=none", kind: "claim" })
    const out = await resendClaimEmail(fakeContainer({}).container, "cus_1", { now: NOW, config: {} as never })
    expect(out).toMatchObject({ result: "not_sent", reason: "EMAIL_PROVIDER=none" })
  })
})

describe("listEmailLog order_id filter", () => {
  const container = () => {
    const listAndCountNotifications = jest.fn(async () => [[], 0])
    return { listAndCountNotifications, scope: { resolve: () => ({ listAndCountNotifications }) } as never }
  }

  it("filters by order resource", async () => {
    const { listAndCountNotifications, scope } = container()
    await listEmailLog(scope, { order_id: "order_01ABC" })
    expect(listAndCountNotifications).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "email", resource_type: "order", resource_id: "order_01ABC" }),
      expect.anything()
    )
  })

  it("matches nothing for a malformed id instead of listing everything", async () => {
    const { listAndCountNotifications, scope } = container()
    await listEmailLog(scope, { order_id: "x; drop" })
    const filters = (listAndCountNotifications.mock.calls[0] as unknown[])[0] as Record<string, unknown>
    expect(filters.resource_type).toBe("order")
    expect(filters.resource_id).not.toBe("x; drop")
  })

  it("leaves the filter off when no order id is given", async () => {
    const { listAndCountNotifications, scope } = container()
    await listEmailLog(scope, {})
    const filters = (listAndCountNotifications.mock.calls[0] as unknown[])[0] as Record<string, unknown>
    expect(filters).not.toHaveProperty("resource_id")
  })
})
