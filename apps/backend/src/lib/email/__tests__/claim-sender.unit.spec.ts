import {
  isImportedCustomer,
  isUnclaimedIdentity,
  isVerifiedImport,
  recordClaimInvite,
  scanClaimCandidates,
  selectEligible,
  type ClaimCandidate,
} from "../claim"
import { parseClaimArgs, runClaimSender, type ClaimSenderDeps } from "../claim-sender"
import { config, fakeContainer } from "./fakes"

const T0 = Date.parse("2026-10-01T00:00:00.000Z")
const NOW = Date.parse("2026-10-20T00:00:00.000Z")

function candidate(n: number, extra: Partial<ClaimCandidate> = {}): ClaimCandidate {
  return {
    customerId: `cus_${n}`,
    email: `person${n}@example.test`,
    firstName: null,
    authIdentityId: `authid_${n}`,
    appMetadata: { customer_id: `cus_${n}` },
    invitedAt: null,
    inviteCount: 0,
    ...extra,
  }
}

describe("parseClaimArgs", () => {
  it("is a dry run unless --confirm is present", () => {
    expect(parseClaimArgs([]).dryRun).toBe(true)
    expect(parseClaimArgs(["confirm", "limit=3"]).dryRun).toBe(true) // bare words are not flags
    expect(parseClaimArgs(["--confirm"]).dryRun).toBe(false)
  })

  it("--dry-run wins over --confirm", () => {
    const o = parseClaimArgs(["--confirm", "--dry-run"])
    expect(o.confirm).toBe(true)
    expect(o.dryRun).toBe(true)
  })

  it("reads limit, delay, resend window and a single target", () => {
    expect(parseClaimArgs(["--confirm", "--limit=5", "--delay-ms", "250", "--resend-after-days=7", "--only-email=a@x.co"])).toMatchObject({
      limit: 5,
      delayMs: 250,
      resendAfterDays: 7,
      onlyEmail: "a@x.co",
    })
    expect(parseClaimArgs([])).toMatchObject({ limit: 50, delayMs: 2000, resendAfterDays: null, onlyEmail: null })
    expect(() => parseClaimArgs(["--limit=abc"])).toThrow(/whole number/)
  })
})

describe("claim state", () => {
  it("recognises imported customers by legacy_user_id", () => {
    expect(isImportedCustomer({ legacy_user_id: "k57abc" })).toBe(true)
    expect(isImportedCustomer({ legacy_user_id: "" })).toBe(false)
    expect(isImportedCustomer({})).toBe(false)
    expect(isImportedCustomer(null)).toBe(false)
  })

  it("an identity is unclaimed until its provider identity is updated", () => {
    const created = new Date(T0).toISOString()
    expect(isUnclaimedIdentity({ created_at: created, updated_at: new Date(T0 + 500).toISOString() })).toBe(true)
    expect(isUnclaimedIdentity({ created_at: created, updated_at: new Date(T0 + 86_400_000).toISOString() })).toBe(false)
    expect(isUnclaimedIdentity({ created_at: created })).toBe(false)
  })

  it("selectEligible skips invited people unless a resend window has passed, and can target one address", () => {
    const fresh = candidate(1)
    const recent = candidate(2, { invitedAt: new Date(NOW - 2 * 86_400_000).toISOString(), inviteCount: 1 })
    const old = candidate(3, { invitedAt: new Date(NOW - 10 * 86_400_000).toISOString(), inviteCount: 1 })
    expect(selectEligible([fresh, recent, old], { now: NOW, resendAfterDays: null })).toEqual([fresh])
    expect(selectEligible([fresh, recent, old], { now: NOW, resendAfterDays: 7 })).toEqual([fresh, old])
    expect(selectEligible([fresh, recent, old], { now: NOW, resendAfterDays: 7, onlyEmail: "PERSON3@example.test" })).toEqual([old])
  })

  it("recordClaimInvite keeps customer_id and counts invites", async () => {
    const world = fakeContainer()
    await recordClaimInvite(world.container, candidate(1, { inviteCount: 2 }), NOW)
    const [[payload]] = world.auth.updateAuthIdentities.mock.calls as unknown as [[Array<{ app_metadata: any }>]]
    expect(payload[0].app_metadata.customer_id).toBe("cus_1")
    expect(payload[0].app_metadata.claim_invite).toEqual({ sent_at: new Date(NOW).toISOString(), count: 3 })
  })

  it("scanClaimCandidates finds only imported, unclaimed customers whose identity belongs to them", async () => {
    const created = new Date(T0).toISOString()
    const mk = (n: number) => ({
      id: `cus_${n}`,
      email: `p${n}@example.test`,
      first_name: null,
      metadata: { legacy_user_id: `l${n}` },
      loyalty_account: { id: `loyacc_${n}`, legacy_user_id: `l${n}`, customer_id: `cus_${n}` },
    })
    const identity = (n: number, afterMs: number, owner = `cus_${n}`) => ({
      entity_id: `p${n}@example.test`,
      created_at: created,
      updated_at: new Date(T0 + afterMs).toISOString(),
      auth_identity_id: `authid_${n}`,
      auth_identity: { id: `authid_${n}`, app_metadata: { customer_id: owner } },
    })
    // cus_4 / cus_5 only CLAIM to be imports (customer-editable metadata): no matching loyalty account.
    const forgedNoLoyalty = { ...mk(4), loyalty_account: null }
    const forgedWrongLoyalty = { ...mk(5), loyalty_account: { id: "loyacc_5", legacy_user_id: "l1", customer_id: "cus_5" } }
    const world = fakeContainer({
      customers: [mk(1), mk(2), mk(3), forgedNoLoyalty, forgedWrongLoyalty, { id: "cus_9", email: "native@example.test", metadata: null }],
      identities: [identity(1, 10), identity(2, 3 * 86_400_000), identity(3, 10, "cus_someone_else"), identity(4, 10), identity(5, 10)],
    })
    const scan = await scanClaimCandidates(world.container)
    expect(scan).toMatchObject({ imported: 3, withIdentity: 2, unclaimed: 1 })
    expect(scan.candidates.map((c) => c.customerId)).toEqual(["cus_1"])
  })

  it("M4: isVerifiedImport needs the linked loyalty account with the same legacy_user_id", () => {
    const customer = { id: "cus_1", metadata: { legacy_user_id: "l1" } }
    expect(isVerifiedImport({ ...customer, loyalty_account: { id: "la", legacy_user_id: "l1", customer_id: "cus_1" } })).toBe(true)
    expect(isVerifiedImport({ ...customer, loyalty_account: null })).toBe(false)
    expect(isVerifiedImport({ ...customer, loyalty_account: { id: "la", legacy_user_id: "l2", customer_id: "cus_1" } })).toBe(false)
    expect(isVerifiedImport({ ...customer, loyalty_account: { id: "la", legacy_user_id: "l1", customer_id: "cus_2" } })).toBe(false)
    expect(isVerifiedImport({ id: "cus_1", metadata: {}, loyalty_account: { id: "la", legacy_user_id: "l1", customer_id: "cus_1" } })).toBe(false)
  })
})

describe("runClaimSender", () => {
  function deps(
    candidates: ClaimCandidate[],
    sendOne: jest.Mock = jest.fn(async () => ({ status: "sent" as const }))
  ): ClaimSenderDeps & { sendOne: jest.Mock; sleep: jest.Mock } {
    return {
      scan: async () => ({
        customersScanned: 10,
        imported: candidates.length,
        withIdentity: candidates.length,
        unclaimed: candidates.length,
        candidates,
      }),
      sendOne,
      sleep: jest.fn(async () => undefined),
      now: () => NOW,
    } as never
  }
  const people = [candidate(1), candidate(2), candidate(3)]

  it("dry run prints counts only: no token, no email, no address in the log", async () => {
    const world = fakeContainer()
    const d = deps(people)
    const summary = await runClaimSender(world.container, parseClaimArgs([]), d, config())
    expect(summary).toMatchObject({ dryRun: true, imported: 3, unclaimed: 3, eligible: 3, batch: 3, sent: 0 })
    expect(d.sendOne).not.toHaveBeenCalled()
    expect(world.module.createNotifications).not.toHaveBeenCalled()
    expect(world.auth.updateAuthIdentities).not.toHaveBeenCalled()
    const logged = world.logs.map((l) => l.message).join("\n")
    expect(logged).toContain("DRY RUN")
    expect(logged).toContain("unclaimed=3")
    expect(logged).not.toMatch(/@example\.test|person\d/)
  })

  it("--confirm --dry-run is still a dry run", async () => {
    const world = fakeContainer()
    const d = deps(people)
    await runClaimSender(world.container, parseClaimArgs(["--confirm", "--dry-run"]), d, config())
    expect(d.sendOne).not.toHaveBeenCalled()
  })

  it("--confirm sends up to --limit, throttled between emails", async () => {
    const world = fakeContainer()
    const d = deps(people)
    const summary = await runClaimSender(world.container, parseClaimArgs(["--confirm", "--limit=2", "--delay-ms=500"]), d, config())
    expect(summary).toMatchObject({ dryRun: false, eligible: 3, batch: 2, sent: 2 })
    expect(d.sendOne).toHaveBeenCalledTimes(2)
    expect(d.sleep).toHaveBeenCalledTimes(1)
    expect(d.sleep).toHaveBeenCalledWith(500)
  })

  it("skips already-invited customers", async () => {
    const world = fakeContainer()
    const d = deps([candidate(1, { invitedAt: new Date(NOW - 86_400_000).toISOString(), inviteCount: 1 }), candidate(2)])
    const summary = await runClaimSender(world.container, parseClaimArgs(["--confirm", "--delay-ms=0"]), d, config())
    expect(summary).toMatchObject({ alreadyInvited: 1, eligible: 1, sent: 1 })
  })

  it("stops after repeated failures", async () => {
    const world = fakeContainer()
    const many = Array.from({ length: 12 }, (_, i) => candidate(i + 1))
    const d = deps(many, jest.fn(async () => ({ status: "failed" as const, reason: "provider down" })))
    const summary = await runClaimSender(world.container, parseClaimArgs(["--confirm", "--delay-ms=0"]), d, config())
    expect(summary.aborted).toBe(true)
    expect(summary.failed).toBe(5)
    expect(d.sendOne).toHaveBeenCalledTimes(5)
  })

  it("refuses to send when email is switched off", async () => {
    const world = fakeContainer()
    await expect(
      runClaimSender(world.container, parseClaimArgs(["--confirm"]), deps(people), config({ provider: "none" }))
    ).rejects.toThrow(/EMAIL_PROVIDER=none/)
  })
})
