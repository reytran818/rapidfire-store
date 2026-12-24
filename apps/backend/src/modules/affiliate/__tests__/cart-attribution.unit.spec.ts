import { recordCartAttribution } from "../../../lib/affiliate/cart-attribution"
import { FakeAffiliateService, fakeScope } from "./fakes"

const NOW = new Date("2026-10-11T12:00:00Z")
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000)

function setup() {
  const service = new FakeAffiliateService()
  const { affiliate, code } = service.seedAffiliate()
  const other = service.seedAffiliate({ name: "Other", email: "other@example.com" }, { code: "Winter", code_key: "winter" })
  const scope = fakeScope(service, {}, { cart_1: { id: "cart_1", completed_at: null, customer_id: null, email: "buyer@example.com" }, cart_done: { id: "cart_done", completed_at: "2026-10-01" } }, {}, { locking: true })
  return { service, affiliate, code, other, scope }
}
const record = (scope: any, code: string, extra: Record<string, unknown> = {}) =>
  recordCartAttribution(scope, { cartId: "cart_1", code, source: "link", now: NOW, clickedAt: daysAgo(1), ...extra } as never)

describe("recording a cart's referral code", () => {
  it("stores code -> cart with first/last seen, matching the code case-insensitively", async () => {
    const { service, scope } = setup()
    const out = await record(scope, "SPRING")
    expect(out.ok).toBe(true)
    expect(service.attributions.rows).toHaveLength(1)
    expect(service.attributions.rows[0]).toMatchObject({ cart_id: "cart_1", code_key: "spring", first_seen_at: daysAgo(1), last_seen_at: daysAgo(1) })
  })

  it("rejects unknown, inactive, and paused codes with the same neutral answer", async () => {
    const { service, code, other, scope } = setup()
    expect(await record(scope, "NOPE")).toEqual({ ok: false, reason: "invalid_code" })
    code.active = false
    expect(await record(scope, "Spring")).toEqual({ ok: false, reason: "invalid_code" })
    other.affiliate.status = "paused"
    expect(await record(scope, "Winter")).toEqual({ ok: false, reason: "invalid_code" })
    other.affiliate.status = "pending"
    expect(await record(scope, "Winter")).toEqual({ ok: false, reason: "invalid_code" })
    expect(service.attributions.rows).toHaveLength(0)
  })

  it("last click wins across codes", async () => {
    const { service, scope } = setup()
    await record(scope, "Spring", { clickedAt: daysAgo(5) })
    await record(scope, "Winter", { clickedAt: daysAgo(2) })
    expect(service.attributions.rows).toHaveLength(1)
    expect(service.attributions.rows[0].code_key).toBe("winter")
    await record(scope, "Spring", { clickedAt: daysAgo(4) }) // an older click arriving late
    expect(service.attributions.rows[0].code_key).toBe("winter")
  })

  it("keeps first_seen_at when the same code comes back", async () => {
    const { service, scope } = setup()
    await record(scope, "Spring", { clickedAt: daysAgo(6) })
    await record(scope, "Spring", { clickedAt: daysAgo(1) })
    expect(service.attributions.rows[0]).toMatchObject({ first_seen_at: daysAgo(6), last_seen_at: daysAgo(1) })
  })

  it("refuses a click outside the attribution window", async () => {
    const { service, scope } = setup()
    expect(await record(scope, "Spring", { clickedAt: daysAgo(31) })).toEqual({ ok: false, reason: "outside_window" })
    service.settings.attribution_window_days = 60
    expect((await record(scope, "Spring", { clickedAt: daysAgo(31) })).ok).toBe(true)
    expect(service.attributions.rows).toHaveLength(1)
  })

  it("a click time in the future is clamped to now", async () => {
    const { service, scope } = setup()
    await record(scope, "Spring", { clickedAt: new Date(NOW.getTime() + 60_000) })
    expect(service.attributions.rows[0].last_seen_at).toEqual(NOW)
  })

  it("refuses unknown and completed carts", async () => {
    const { scope } = setup()
    expect(await recordCartAttribution(scope, { cartId: "cart_missing", code: "Spring", source: "link", now: NOW })).toEqual({ ok: false, reason: "cart_not_found" })
    expect(await recordCartAttribution(scope, { cartId: "cart_done", code: "Spring", source: "link", now: NOW })).toEqual({ ok: false, reason: "cart_completed" })
  })

  it("refuses a cart that already belongs to the affiliate (self-referral)", async () => {
    const { service, scope } = setup()
    service.affiliates.rows[0].email = "buyer@example.com"
    expect(await record(scope, "Spring")).toEqual({ ok: false, reason: "self_referral" })
  })

  it("does nothing while the program is off, and a typed checkout code needs allow_checkout_code", async () => {
    const { service, scope } = setup()
    service.settings.allow_checkout_code = false
    expect(await record(scope, "Spring", { source: "checkout" })).toEqual({ ok: false, reason: "disabled" })
    expect((await record(scope, "Spring")).ok).toBe(true)
    service.settings.program_enabled = false
    expect(await record(scope, "Spring")).toEqual({ ok: false, reason: "disabled" })
  })

  it("a code typed at checkout counts as a click now and replaces the cookie code", async () => {
    const { service, scope } = setup()
    await record(scope, "Spring", { clickedAt: daysAgo(3) })
    await record(scope, "Winter", { source: "checkout", clickedAt: undefined })
    expect(service.attributions.rows[0]).toMatchObject({ code_key: "winter", source: "checkout", last_seen_at: NOW })
  })

  it("answers with the STORED winning code (and its promotion) when an older click loses", async () => {
    const { service, scope } = setup()
    service.codes.rows[0].promotion_code = "SPRING10"
    await record(scope, "Winter", { clickedAt: daysAgo(1) }) // newer click on the code without a promotion
    const out = await record(scope, "Spring", { clickedAt: daysAgo(5) }) // an older click on the promoted code
    expect(out).toMatchObject({ ok: true, action: "keep", code: { code_key: "winter", promotion_code: null } })
    expect(service.attributions.rows[0].code_key).toBe("winter")
  })

  it.each([
    { incomingDaysAgo: 5, winner: "winter", action: "keep", promotion: "WINTER10" },
    { incomingDaysAgo: 1, winner: "spring", action: "update", promotion: null },
  ])("merges an insert conflict and returns the stored $winner winner", async ({ incomingDaysAgo, winner, action, promotion }) => {
    const { service, other, scope } = setup()
    other.code.promotion_code = "WINTER10"
    const create = service.createAffiliateCartAttributions
    jest.spyOn(service, "createAffiliateCartAttributions").mockImplementationOnce(async (data) => {
      await create({ ...data, code_id: other.code.id, code_key: "winter", first_seen_at: daysAgo(3), last_seen_at: daysAgo(3) })
      return create(data) // The table's real uniqueness check rejects the competing insert.
    })

    expect(await record(scope, "Spring", { clickedAt: daysAgo(incomingDaysAgo) })).toMatchObject({
      ok: true, action, code: { code_key: winner, promotion_code: promotion },
    })
    expect(service.attributions.rows).toHaveLength(1)
    expect(service.attributions.rows[0]).toMatchObject({ code_key: winner, last_seen_at: daysAgo(Math.min(incomingDaysAgo, 3)) })
  })

  it("never substitutes the incoming code when the stored winning code is missing", async () => {
    const { service, scope } = setup()
    await record(scope, "Winter", { clickedAt: daysAgo(1) })
    service.codes.rows = service.codes.rows.filter((row) => row.code_key !== "winter")
    expect(await record(scope, "Spring", { clickedAt: daysAgo(5) })).toEqual({ ok: false, reason: "invalid_code" })
    expect(service.attributions.rows[0].code_key).toBe("winter")
  })
})
