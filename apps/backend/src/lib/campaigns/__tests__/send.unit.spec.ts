import { config, fakeContainer, fakeNotificationModule } from "../../email/__tests__/fakes"
import { fakeLifecycleService } from "../../email/__tests__/lifecycle-fakes"
import { DEFAULT_COMPLIANCE_FOOTER } from "../../email/config"
import { campaignId, validateCampaign, type Campaign } from "../campaign"
import { campaignAudienceSummary, previewCampaign, sendCampaignBatch, sendCampaignTest } from "../send"

const SECRET = "unit-test-secret-0123456789"
beforeAll(() => {
  process.env.EMAIL_TOKEN_SECRET = SECRET
})
afterAll(() => {
  delete process.env.EMAIL_TOKEN_SECRET
})

const draft = (patch: Record<string, unknown> = {}): Campaign => {
  const out = validateCampaign({
    name: "October news",
    subject: "New on the menu",
    headline: "What is new this month",
    paragraphs: ["We added new products to the menu this month.", "Browse the menu any time."],
    shop_link: true,
    ...patch,
  })
  if (!out.ok) throw new Error(out.errors.join("; "))
  return out.campaign
}

type Seed = { email: string; marketing?: "none" | "pending" | "confirmed"; customer_id?: string | null }

async function setup(opts: { seeds?: Seed[]; suppressed?: string[]; enabled?: boolean; failWith?: string } = {}) {
  const lifecycle = fakeLifecycleService({ campaigns_enabled: opts.enabled ?? true } as never)
  const svc = lifecycle.service as any
  for (const s of opts.seeds ?? []) {
    await svc.createEmailPreferences({ email: s.email, marketing: s.marketing ?? "confirmed", customer_id: s.customer_id ?? null })
  }
  for (const email of opts.suppressed ?? []) {
    await svc.createEmailSuppressions({ email, reason: "unsubscribed" })
  }
  const notifications = fakeNotificationModule({ failWith: opts.failWith })
  const world = fakeContainer({}, notifications, { emailLifecycle: lifecycle.service })
  return { ...world, lifecycle, svc }
}

const people = (n: number): Seed[] => Array.from({ length: n }, (_, i) => ({ email: `p${String(i).padStart(2, "0")}@example.test`, customer_id: `cus_${i}` }))
const live = (patch: Record<string, unknown> = {}) => config({ provider: "local", production: false, ...patch })

describe("campaigns are OFF until a staff switch is on", () => {
  it("refuses a batch while campaigns_enabled is false, and sends nothing", async () => {
    const w = await setup({ seeds: people(3), enabled: false })
    const cfg = live({ devAllowlist: ["qa@example.test"] })
    await expect(sendCampaignBatch(w.container, draft(), { config: cfg })).rejects.toThrow(/switched off/)
    expect(w.delivered).toHaveLength(0)
  })

  it("a staff test works while campaigns are off, and mails only the exact test addresses", async () => {
    const w = await setup({ seeds: people(3), enabled: false })
    const out = await sendCampaignTest(w.container, draft(), { config: live({ devAllowlist: ["qa@example.test"] }) })
    expect(out.sent).toBe(1)
    expect(w.delivered.map((d) => d.to)).toEqual(["qa@example.test"])
  })

  it("a staff test still needs a real provider setting and passing text while campaigns are off", async () => {
    const w = await setup({ enabled: false })
    await expect(sendCampaignTest(w.container, draft(), { config: live({ provider: "none", devAllowlist: ["qa@example.test"] }) })).rejects.toThrow(/Email is off/)
    await expect(sendCampaignTest(w.container, { ...draft(), subject: "Great sale, save 20%" }, { config: live({ devAllowlist: ["qa@example.test"] }) })).rejects.toThrow(/advertising rules/)
  })

  it("is off by default in the stored settings", async () => {
    const lifecycle = fakeLifecycleService()
    const world = fakeContainer({}, fakeNotificationModule(), { emailLifecycle: lifecycle.service })
    await expect(sendCampaignBatch(world.container, draft(), { config: live() })).rejects.toThrow(/switched off/)
  })

  it("refuses when email is off (EMAIL_PROVIDER=none) or production still lacks the postal address and footer", async () => {
    const w = await setup({ seeds: people(2) })
    await expect(sendCampaignBatch(w.container, draft(), { config: live({ provider: "none" }) })).rejects.toThrow(/email is off/i)
    await expect(
      sendCampaignBatch(w.container, draft(), { config: config({ provider: "sendgrid", production: true, postalAddress: null, complianceFooter: DEFAULT_COMPLIANCE_FOOTER }) })
    ).rejects.toThrow(/EMAIL_POSTAL_ADDRESS/)
    expect(w.delivered).toHaveLength(0)
  })
})

describe("sending a batch through sendMarketingEmail", () => {
  it("mails only confirmed, unsuppressed addresses, with the unsubscribe footer and the advertisement line", async () => {
    const w = await setup({
      seeds: [{ email: "yes@example.test", customer_id: "cus_1" }, { email: "wait@example.test", marketing: "pending" }, { email: "no@example.test", marketing: "none" }, { email: "gone@example.test" }],
      suppressed: ["gone@example.test"],
    })
    const out = await sendCampaignBatch(w.container, draft(), { config: live() })
    expect(out).toMatchObject({ sent: 1, failed: 0, done: true, next_cursor: null })
    expect(w.delivered.map((d) => d.to)).toEqual(["yes@example.test"])
    const mail = w.delivered[0]
    expect(mail.template).toBe("store-news")
    expect(mail.content.text).toContain("This is an advertisement from Rapid Fire.")
    expect(mail.content.html).toContain("/us/unsubscribe?t=")
    expect(mail.resource_id).toBe(campaignId(draft()))
  })

  it("is idempotent per campaign and recipient: sending the same campaign again mails nobody twice", async () => {
    const w = await setup({ seeds: people(4) })
    const first = await sendCampaignBatch(w.container, draft(), { config: live() })
    const second = await sendCampaignBatch(w.container, draft(), { config: live() })
    expect(first.sent).toBe(4)
    expect(second.sent).toBe(0)
    expect(second.skipped.duplicate).toBe(4)
    expect(w.delivered).toHaveLength(4)
    // A different campaign name is a different campaign.
    const other = await sendCampaignBatch(w.container, draft({ name: "November news" }), { config: live() })
    expect(other.sent).toBe(4)
    expect(w.delivered).toHaveLength(8)
  })

  it("goes in batches: the cursor continues where it stopped, nobody is skipped or repeated", async () => {
    const w = await setup({ seeds: people(5) })
    const seen: string[] = []
    let cursor: string | null = null
    let calls = 0
    do {
      const out: Awaited<ReturnType<typeof sendCampaignBatch>> = await sendCampaignBatch(w.container, draft(), { config: live(), cursor, batchSize: 2 })
      expect(out.processed).toBeLessThanOrEqual(2)
      cursor = out.next_cursor
      calls++
    } while (cursor && calls < 10)
    for (const d of w.delivered) seen.push(d.to)
    expect(calls).toBe(3)
    expect(seen.sort()).toEqual(people(5).map((p) => p.email))
    expect(new Set(seen).size).toBe(5)
  })

  it("caps the batch size", async () => {
    const w = await setup({ seeds: people(30) })
    const out = await sendCampaignBatch(w.container, draft(), { config: live(), batchSize: 100000 })
    expect(out.processed).toBeLessThanOrEqual(100)
  })

  it("stops after 5 failures in a row and says where to resume", async () => {
    const w = await setup({ seeds: people(12), failWith: "provider down" })
    const out = await sendCampaignBatch(w.container, draft(), { config: live(), batchSize: 50 })
    expect(out.stopped).toBe("too_many_failures")
    expect(out.failed).toBe(5)
    expect(out.done).toBe(false)
    expect(out.processed).toBe(5)
    expect(out.next_cursor).not.toBeNull()
  })

  it("an address that unsubscribes between two batches is not mailed by the second", async () => {
    const w = await setup({ seeds: people(4) })
    const first = await sendCampaignBatch(w.container, draft(), { config: live(), batchSize: 2 })
    await w.svc.createEmailSuppressions({ email: "p03@example.test", reason: "unsubscribed" })
    const second = await sendCampaignBatch(w.container, draft(), { config: live(), cursor: first.next_cursor, batchSize: 2 })
    expect(second.sent).toBe(1)
    expect(w.delivered.map((d) => d.to)).not.toContain("p03@example.test")
  })
})

describe("the advertising screen", () => {
  it("refuses blocked text for a send, a test and a preview's sendable flag", async () => {
    const w = await setup({ seeds: people(2) })
    const bad = draft({ paragraphs: ["Everything is 20% off this weekend."] })
    await expect(sendCampaignBatch(w.container, bad, { config: live() })).rejects.toThrow(/advertising rules/)
    await expect(sendCampaignTest(w.container, bad, { config: live({ devAllowlist: ["qa@example.test"] }) })).rejects.toThrow(/advertising rules/)
    expect(previewCampaign(bad, live()).sendable).toBe(false)
    expect(previewCampaign(draft(), live()).sendable).toBe(true)
    expect(w.delivered).toHaveLength(0)
  })
})

describe("the test send", () => {
  it("goes only to exact EMAIL_DEV_ALLOWLIST addresses, marked as a test, without needing their consent", async () => {
    const w = await setup({ seeds: people(2) })
    const out = await sendCampaignTest(w.container, draft(), { config: live({ devAllowlist: ["qa@example.test", "@staff.example.test", "qa2@example.test"] }) })
    expect(out).toMatchObject({ sent: 2, addresses: 2 })
    expect(w.delivered.map((d) => d.to).sort()).toEqual(["qa2@example.test", "qa@example.test"])
    expect(w.delivered[0].content.subject).toBe("[Test] New on the menu")
    expect(w.delivered[0].content.html).toContain("/us/unsubscribe?t=")
  })
  it("says so when no test address is configured and never falls back to customers", async () => {
    const w = await setup({ seeds: people(2) })
    await expect(sendCampaignTest(w.container, draft(), { config: live({ devAllowlist: [] }) })).rejects.toThrow(/EMAIL_DEV_ALLOWLIST/)
    expect(w.delivered).toHaveLength(0)
  })
  it("an unsubscribed test address is still respected", async () => {
    const w = await setup({ suppressed: ["qa@example.test"] })
    const out = await sendCampaignTest(w.container, draft(), { config: live({ devAllowlist: ["qa@example.test"] }) })
    expect(out.sent).toBe(0)
    expect(w.delivered).toHaveLength(0)
  })
})

describe("audience summary", () => {
  it("counts the audience and reports readiness without sending", async () => {
    const w = await setup({ seeds: [...people(3), { email: "x@example.test", marketing: "pending" }], enabled: false })
    const out = await campaignAudienceSummary(w.container, live({ devAllowlist: ["qa@example.test", "@staff.example.test"] }))
    expect(out).toMatchObject({ enabled: false, audience: 3, test_addresses: 1, provider: "local", blockers: [] })
    expect(w.delivered).toHaveLength(0)
  })
})
