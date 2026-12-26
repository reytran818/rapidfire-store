import { fakeContainer, fakeNotificationModule, config } from "../../email/__tests__/fakes"
import { fakeLifecycleService } from "../../email/__tests__/lifecycle-fakes"
import { unsubscribePreference, ensurePreference } from "../../email/preferences"
import { verifyToken } from "../../email/tokens"
import { createAgeVerification } from "../../age-verification"
import { reconcileRecoveries, runAbandonedCartReminders } from "../abandoned-runner"

const H = 3_600_000
const T0 = Date.parse("2026-10-11T12:00:00Z")
const ago = (hours: number, from = T0) => new Date(from - hours * H).toISOString()
const SECRET = "unit-test-secret-0123456789"

beforeAll(() => {
  process.env.EMAIL_TOKEN_SECRET = SECRET
  process.env.AGE_VERIFICATION_SECRET = "age-test-secret-0123456789"
})
afterAll(() => {
  delete process.env.EMAIL_TOKEN_SECRET
  delete process.env.AGE_VERIFICATION_SECRET
})

// A genuine signed 21+ record for this cart (what POST /store/carts/:id/age-verification stores).
const ageMeta = (cartId: string) => ({ age_verification: createAgeVerification(cartId, new Date(T0)) })

type CartRow = Record<string, any>
const cartRow = (over: CartRow = {}): CartRow => ({
  id: "cart_1",
  email: "buyer@example.test",
  customer_id: null,
  currency_code: "usd",
  created_at: ago(30),
  updated_at: ago(25),
  completed_at: null,
  item_subtotal: 16,
  total: 16,
  customer: null,
  shipping_address: { first_name: "Sam" },
  items: [
    { variant_id: "variant_1", title: "Example Pre-roll", product_title: "Example Pre-roll", variant_title: "1 g", quantity: 2, unit_price: 8, total: 16 },
  ],
  payment_collection: null,
  metadata: ageMeta((over.id as string) ?? "cart_1"),
  ...over,
})

function setup(opts: { carts?: CartRow[]; orders?: CartRow[]; settings?: Record<string, unknown>; stock?: Record<string, any>; failWith?: string; bridge?: unknown } = {}) {
  const lifecycle = fakeLifecycleService({
    abandoned_enabled: true,
    abandoned_enabled_at: ago(24 * 10),
    // Most tests are about timing and exclusions: they widen the audience. The default audience has its own tests.
    abandoned_require_opt_in: false,
    ...(opts.settings ?? {}),
  } as never)
  const state = { carts: opts.carts ?? [cartRow()], orders: opts.orders ?? [], links: [] as CartRow[] }
  const stock = opts.stock ?? {
    variant_1: {
      id: "variant_1",
      manage_inventory: true,
      allow_backorder: false,
      product: { status: "published" },
      inventory_items: [{ required_quantity: 1, inventory: { location_levels: [{ stocked_quantity: 10, reserved_quantity: 1 }] } }],
    },
  }
  const query = {
    graph: jest.fn(async ({ entity, filters = {} }: { entity: string; filters?: Record<string, any> }) => {
      switch (entity) {
        case "cart": {
          const ids: string[] | undefined = Array.isArray(filters.id) ? filters.id : filters.id ? [filters.id] : undefined
          const rows = state.carts.filter((c) => {
            if (ids) return ids.includes(c.id)
            if (filters.completed_at === null && c.completed_at) return false
            if (filters.updated_at) {
              const t = Date.parse(c.updated_at)
              if (t < filters.updated_at.$gte.getTime() || t > filters.updated_at.$lte.getTime()) return false
            }
            return Boolean(c.email)
          })
          return { data: rows }
        }
        case "order":
          return { data: state.orders.filter((o) => !filters.id || ([] as string[]).concat(filters.id).includes(o.id)) }
        case "order_cart":
          return { data: state.links.filter((l) => ([] as string[]).concat(filters.cart_id).includes(l.cart_id)) }
        case "variant":
          return { data: Object.values(stock) }
        default:
          return { data: [] }
      }
    }),
  }
  const notifications = fakeNotificationModule({ failWith: opts.failWith })
  const world = fakeContainer({}, notifications, { emailLifecycle: lifecycle.service, query, ...(opts.bridge ? { octocartBridge: opts.bridge } : {}) })
  return { ...world, lifecycle, state }
}

const run = (w: ReturnType<typeof setup>, now = T0, extra = {}) =>
  runAbandonedCartReminders(w.container, { now, config: config({ provider: "local", production: false }), ...extra })

describe("abandoned-cart runner", () => {
  it("does nothing while the feature is off (the default)", async () => {
    const w = setup({ settings: { abandoned_enabled: false } })
    const summary = await run(w)
    expect(summary.enabled).toBe(false)
    expect(w.delivered).toHaveLength(0)
    expect(w.lifecycle.carts.size).toBe(0)
  })

  it("sends nothing about a cart that was paid at the main store or is on its way there, and reminds again when it came back", async () => {
    const after = async (paid: unknown, state: string) => {
      const w = setup({ bridge: { options: { role: "sub-brand" }, findRecord: async () => paid, records: async () => [{ state, facts: { transfer_id: "transfer_1" } }] } })
      const summary = await run(w)
      return [summary.sent, w.delivered.length, summary.skipped["skip:main_store"] ?? 0]
    }
    expect(await after({ id: "paid" }, "closed")).toEqual([0, 0, 1])
    expect(await after(null, "sent")).toEqual([0, 0, 1])
    expect(await after(null, "closed")).toEqual([1, 1, 0])
  })

  it("sends the first reminder at 24 h with a signed restore link and an unsubscribe footer", async () => {
    const w = setup()
    const summary = await run(w)
    expect(summary.sent).toBe(1)
    expect(w.delivered).toHaveLength(1)
    const mail = w.delivered[0]
    expect(mail.template).toBe("abandoned-cart-1")
    expect(mail.idempotency_key).toBe("abandoned-cart-1:cart_1")
    expect(mail.content.subject).toBe("You left items in your Rapid Fire cart")
    expect(mail.content.text).toContain("Example Pre-roll")
    expect(mail.content.text).toContain("Unsubscribe: https://")
    const link = /https:\/\/shop\.example\.test\/us\/cart\/recover\?t=([^\s]+)/.exec(mail.content.text)
    expect(link).not.toBeNull()
    const token = verifyToken(decodeURIComponent(link![1]), "cart", SECRET, T0)
    expect(token.ok && token.payload.i).toBe("cart_1")
    // the link carries nothing but the token: no email, no cart contents
    expect(link![0]).not.toContain("buyer")
    expect([...w.lifecycle.carts.values()][0]).toMatchObject({ cart_id: "cart_1", reminders_sent: 1, status: "active", value_cents: 1600, item_count: 2 })
  })

  it("links the email-preferences page only for people with an account (Medusa also makes guest customers)", async () => {
    const guest = setup({ carts: [cartRow({ customer_id: "cus_guest", customer: { first_name: null, has_account: false } })] })
    await run(guest)
    expect(guest.delivered[0].content.text).not.toContain("Email preferences:")
    expect(guest.delivered[0].content.text).toContain("Unsubscribe:")

    const member = setup({ carts: [cartRow({ customer_id: "cus_member", customer: { first_name: "Sam", has_account: true } })] })
    await run(member)
    expect(member.delivered[0].content.text).toContain("Hi Sam,")
    expect(member.delivered[0].content.text).toContain("Email preferences: https://shop.example.test/us/account/email-preferences")
  })

  it("is idempotent: running again sends nothing more", async () => {
    const w = setup()
    await run(w)
    await run(w)
    await run(w, T0 + 1000)
    expect(w.delivered).toHaveLength(1)
  })

  it("sends the second reminder later and then stops: two emails maximum", async () => {
    const w = setup()
    await run(w)
    // 48 h later the cart has been idle 73 h
    const later = T0 + 48 * H
    const second = await run(w, later)
    expect(second.sent).toBe(1)
    expect(w.delivered.map((d) => d.template)).toEqual(["abandoned-cart-1", "abandoned-cart-2"])
    expect(w.delivered[1].content.subject).toBe("Your Rapid Fire cart is still saved")
    expect(w.delivered[1].content.text).toContain("last reminder")
    for (const t of [later + 1 * H, later + 24 * H, later + 100 * H]) {
      await run(w, t)
    }
    expect(w.delivered).toHaveLength(2)
  })

  it("does not remind an unsubscribed address, or one that turned cart reminders off", async () => {
    const w = setup()
    const pref = await ensurePreference(w.lifecycle.service as never, "buyer@example.test")
    await unsubscribePreference(w.container, pref.id)
    const summary = await run(w)
    expect(summary.sent).toBe(0)
    expect(summary.skipped["skipped:suppressed"]).toBe(1)

    const w2 = setup()
    const p2 = await ensurePreference(w2.lifecycle.service as never, "buyer@example.test")
    await (w2.lifecycle.service as any).updateEmailPreferences({ id: p2.id, cart_reminders: false })
    expect((await run(w2)).sent).toBe(0)
  })

  it("can be limited to confirmed marketing subscribers", async () => {
    const w = setup({ settings: { abandoned_require_opt_in: true } })
    expect((await run(w)).sent).toBe(0)
    const pref = await ensurePreference(w.lifecycle.service as never, "buyer@example.test")
    await (w.lifecycle.service as any).updateEmailPreferences({ id: pref.id, marketing: "confirmed" })
    expect((await run(w)).sent).toBe(1)
  })

  it("stops when the customer already ordered, when an item is out of stock, or when a crypto payment holds the cart", async () => {
    const ordered = setup({ orders: [{ email: "buyer@example.test", created_at: ago(2) }] })
    expect((await run(ordered)).sent).toBe(0)

    const soldOut = setup({
      stock: {
        variant_1: {
          id: "variant_1",
          manage_inventory: true,
          product: { status: "published" },
          inventory_items: [{ required_quantity: 1, inventory: { location_levels: [{ stocked_quantity: 1, reserved_quantity: 0 }] } }],
        },
      },
    })
    expect((await run(soldOut)).sent).toBe(0)

    const locked = setup({
      carts: [
        cartRow({
          payment_collection: {
            payment_sessions: [{ provider_id: "pp_crypto_default", status: "pending", data: { tx: { hash: "0xabc" } } }],
          },
        }),
      ],
    })
    const summary = await run(locked)
    expect(summary.sent).toBe(0)
    expect(summary.skipped["skip:crypto_locked"]).toBe(1)
  })

  it("does not even load carts too old for any reminder, so a backlog of them cannot crowd out due carts", async () => {
    const old = Array.from({ length: 250 }, (_, i) => cartRow({ id: `cart_old_${i}`, email: `old${i}@example.test`, created_at: ago(400), updated_at: ago(300) }))
    const w = setup({ carts: [...old, cartRow()] })
    const summary = await run(w)
    expect(summary.considered).toBe(1)
    expect(summary.sent).toBe(1)
  })

  it("never reminds carts last touched before the feature was switched on", async () => {
    const w = setup({ settings: { abandoned_enabled_at: ago(1) } })
    expect((await run(w)).sent).toBe(0)
  })

  it("sends one reminder per recipient per day across several carts", async () => {
    const w = setup({
      carts: [cartRow(), cartRow({ id: "cart_2", created_at: ago(31), updated_at: ago(26) })],
    })
    const summary = await run(w)
    expect(summary.sent).toBe(1)
    expect(summary.skipped["skip:recipient_cap"]).toBe(1)
  })

  it("counts a failed send, and gives up on a cart after 3 failures", async () => {
    const w = setup({ failWith: "provider down" })
    await run(w)
    expect([...w.lifecycle.carts.values()][0]).toMatchObject({ send_failures: 1, reminders_sent: 0, status: "active" })
    await run(w, T0 + 1000)
    await run(w, T0 + 2000)
    const row = [...w.lifecycle.carts.values()][0]
    expect(row).toMatchObject({ send_failures: 3, status: "stopped", stop_reason: "send_failed" })
    const failedRuns = w.module.createNotifications.mock.calls.length
    await run(w, T0 + 3000)
    expect(w.module.createNotifications.mock.calls.length).toBe(failedRuns)
  })

  it("a dry run sends and records nothing", async () => {
    const w = setup()
    const summary = await run(w, T0, { dryRun: true })
    expect(summary.sent).toBe(1)
    expect(w.delivered).toHaveLength(0)
    expect(w.lifecycle.carts.size).toBe(0)
  })

  it("a dry run counts only the carts that would really be sent (suppression and preferences apply)", async () => {
    const w = setup()
    const pref = await ensurePreference(w.lifecycle.service as never, "buyer@example.test")
    await unsubscribePreference(w.container, pref.id)
    const summary = await run(w, T0, { dryRun: true })
    expect(summary.sent).toBe(0)
    expect(summary.skipped["skipped:suppressed"]).toBe(1)
  })
})

const D = 24 * H
const paid = { payment_collections: [{ status: "completed" }] }
const unpaid = { payment_collections: [{ status: "awaiting" }] }
const orderRow = (over: CartRow = {}): CartRow => ({
  id: "order_1",
  total: 61.5,
  item_subtotal: 50,
  status: "pending",
  created_at: ago(1),
  ...paid,
  ...over,
})

describe("recovery tracking: recovered means PAID and not canceled, valued at the item subtotal", () => {
  // The recovery sweep yields after RECOVERY_BUDGET_MS of REAL time (Date.now). These tests count pages
  // and cursors, so on a loaded machine the budget ran out early and they saw fewer pages. The clock is
  // frozen here, so they see exactly the page cap; the budget itself is driven explicitly by
  // "yields after a slow page ...", which moves the clock past it.
  let frozenNow = 0
  let clock: jest.SpyInstance<number, []>
  beforeEach(() => {
    frozenNow = Date.now()
    clock = jest.spyOn(Date, "now").mockReturnValue(frozenNow)
  })
  afterEach(() => {
    clock.mockRestore()
  })

  async function reminded(orderOver: CartRow = {}) {
    const w = setup()
    await run(w)
    w.state.carts[0].completed_at = ago(0)
    w.state.links.push({ cart_id: "cart_1", order_id: "order_1" })
    w.state.orders.push(orderRow(orderOver))
    return w
  }
  const row = (w: ReturnType<typeof setup>) => [...w.lifecycle.carts.values()][0]

  it("marks a reminded cart recovered once its order is paid, with the ITEM SUBTOTAL (not the order total)", async () => {
    const w = await reminded()
    expect(await reconcileRecoveries(w.container, T0)).toBe(1)
    expect(row(w)).toMatchObject({ status: "recovered", recovered_order_id: "order_1", recovered_value_cents: 5000 })
    // and the second pass has nothing left to do
    expect(await reconcileRecoveries(w.container, T0)).toBe(0)
  })

  it("an order that is placed but not yet paid is NOT recovered, and is looked at again", async () => {
    const w = await reminded(unpaid)
    expect(await reconcileRecoveries(w.container, T0)).toBe(0)
    expect(row(w).status).toBe("active")
    expect(row(w).recovered_at ?? null).toBeNull()
    // later it is paid (Cash App marked paid by staff)
    w.state.orders[0].payment_collections = [{ status: "completed" }]
    expect(await reconcileRecoveries(w.container, T0 + H)).toBe(1)
    expect(row(w)).toMatchObject({ status: "recovered", recovered_value_cents: 5000 })
  })

  it("a canceled order is never recovered and the row is closed (not looked at again)", async () => {
    const w = await reminded({ status: "canceled", ...unpaid })
    expect(await reconcileRecoveries(w.container, T0)).toBe(0)
    expect(row(w)).toMatchObject({ status: "stopped", stop_reason: "order_canceled", recovered_at: null })
    w.state.orders[0].status = "pending"
    w.state.orders[0].payment_collections = [{ status: "completed" }]
    expect(await reconcileRecoveries(w.container, T0)).toBe(0)
    expect(row(w).status).toBe("stopped")
  })

  it("a paid order that is canceled afterwards no longer counts as recovered", async () => {
    const w = await reminded()
    await reconcileRecoveries(w.container, T0)
    expect(row(w).status).toBe("recovered")
    w.state.orders[0].status = "canceled"
    await reconcileRecoveries(w.container, T0 + D)
    expect(row(w)).toMatchObject({ status: "stopped", stop_reason: "order_canceled", recovered_at: null, recovered_order_id: null, recovered_value_cents: null })
  })

  it("an order still unpaid 30 days after it was placed is given up on", async () => {
    const w = await reminded({ ...unpaid, created_at: ago(1) })
    expect(await reconcileRecoveries(w.container, T0 + 29 * D)).toBe(0)
    expect(row(w).status).toBe("active")
    await reconcileRecoveries(w.container, T0 + 31 * D)
    expect(row(w)).toMatchObject({ status: "stopped", stop_reason: "order_unpaid", recovered_at: null })
  })

  it("a recovered row is still re-checked after 30 days: a later cancellation takes it back out", async () => {
    const w = await reminded()
    await reconcileRecoveries(w.container, T0)
    w.state.orders[0].status = "canceled"
    await reconcileRecoveries(w.container, T0 + 40 * D)
    expect(row(w)).toMatchObject({ status: "stopped", stop_reason: "order_canceled", recovered_value_cents: null })
  })

  it("a row recovered under the old rule (unpaid order, total as value) is demoted, whatever its age", async () => {
    const w = await reminded(unpaid)
    Object.assign(row(w), { status: "recovered", recovered_at: new Date(T0 - 60 * D), recovered_order_id: "order_1", recovered_value_cents: 6150 })
    await reconcileRecoveries(w.container, T0)
    expect(row(w)).toMatchObject({ status: "active", recovered_at: null, recovered_order_id: null, recovered_value_cents: null })
  })

  it("a paid row recovered under the old rule gets the item subtotal as its value", async () => {
    const w = await reminded()
    Object.assign(row(w), { status: "recovered", recovered_at: new Date(T0 - 60 * D), recovered_order_id: "order_1", recovered_value_cents: 6150 })
    await reconcileRecoveries(w.container, T0)
    expect(row(w)).toMatchObject({ status: "recovered", recovered_value_cents: 5000 })
  })

  it("more than 500 stale open rows do not starve a newer reminded cart", async () => {
    const w = await reminded()
    for (let i = 0; i < 520; i++) {
      w.lifecycle.carts.set(`old_${i}`, { id: `old_${i}`, cart_id: `cart_stale_${i}`, status: "active", recovered_at: null, reminders_sent: 1, last_reminder_at: new Date(T0 - (40 + (i % 40)) * D), created_at: new Date(T0 - 80 * D) })
    }
    expect(await reconcileRecoveries(w.container, T0)).toBe(1)
    expect(row(w)).toMatchObject({ status: "recovered" })
  })

  it("an order that is not yet linked to the completed cart is simply waited for", async () => {
    const w = await reminded()
    w.state.links.length = 0
    expect(await reconcileRecoveries(w.container, T0)).toBe(0)
    expect(row(w).status).toBe("active")
  })

  it.each(["active", "stopped"])("keeps scanning a %s row with a 100-day-old reminder and a recent paid order", async (status) => {
    for (const restored of [false, true]) {
      const w = await reminded({ created_at: new Date(T0 - 5 * D).toISOString() })
      Object.assign(row(w), { status, last_reminder_at: new Date(T0 - 100 * D) })
      if (restored) {
        row(w).restored_cart_id = "cart_restored"
        w.state.links[0].cart_id = "cart_restored"
        w.state.carts.push(cartRow({ id: "cart_restored", completed_at: ago(0) }))
      }
      expect(await reconcileRecoveries(w.container, T0)).toBe(1)
      expect(row(w)).toMatchObject({ status: "recovered", recovered_value_cents: 5000 })
    }
  })

  it("waits for payment through the full order payment window", async () => {
    const w = await reminded({ ...unpaid, created_at: new Date(T0 - 15 * D).toISOString() })
    row(w).last_reminder_at = new Date(T0 - 105 * D)
    expect(await reconcileRecoveries(w.container, T0)).toBe(0)
    expect(row(w).status).toBe("active")
    w.state.orders[0].payment_collections = [{ status: "completed" }]
    expect(await reconcileRecoveries(w.container, T0 + 15 * D)).toBe(1)
    expect(row(w)).toMatchObject({ status: "recovered", recovered_value_cents: 5000 })
  })

  it.each(["active", "stopped"])("gives a late order its full payment window on a %s row, for either cart", async (status) => {
    for (const restored of [false, true]) {
      for (const reminderDays of [115, 400]) {
        const w = await reminded({ ...unpaid, created_at: new Date(T0 - 2 * D).toISOString() })
        w.state.carts[0].completed_at = ago(48)
        Object.assign(row(w), { status, last_reminder_at: new Date(T0 - reminderDays * D) })
        if (restored) {
          row(w).restored_cart_id = "cart_restored"
          w.state.carts[0].completed_at = null
          w.state.carts.push(cartRow({ id: "cart_restored", completed_at: ago(48) }))
          w.state.links[0].cart_id = "cart_restored"
        }
        expect(await reconcileRecoveries(w.container, T0)).toBe(0)
        expect(row(w).status).toBe(status)
        expect(await reconcileRecoveries(w.container, T0 + 28 * D)).toBe(0)
        expect(row(w).status).toBe(status)
        w.state.orders[0].payment_collections = [{ status: "completed" }]
        expect(await reconcileRecoveries(w.container, T0 + 28 * D)).toBe(1)
        expect(row(w)).toMatchObject({ status: "recovered", recovered_value_cents: 5000 })
      }
    }
  })

  it("keeps revisiting a demoted row with an old reminder until its recent order is paid", async () => {
    const w = await reminded({ ...unpaid, created_at: new Date(T0 - 2 * D).toISOString() })
    w.state.carts[0].completed_at = ago(48)
    Object.assign(row(w), { status: "recovered", last_reminder_at: new Date(T0 - 400 * D), recovered_at: new Date(T0 - D), recovered_value_cents: 5000 })
    await reconcileRecoveries(w.container, T0)
    expect(row(w)).toMatchObject({ status: "active", recovered_at: null })
    w.state.orders[0].payment_collections = [{ status: "completed" }]
    expect(await reconcileRecoveries(w.container, T0 + 15 * D)).toBe(1)
    expect(row(w)).toMatchObject({ status: "recovered", recovered_value_cents: 5000 })
  })

  it("closes an old reminded row only after its late order exceeds the unpaid window", async () => {
    const w = await reminded({ ...unpaid, created_at: new Date(T0 - 2 * D).toISOString() })
    w.state.carts[0].completed_at = ago(48)
    row(w).last_reminder_at = new Date(T0 - 400 * D)
    await reconcileRecoveries(w.container, T0 + 28 * D)
    expect(row(w).status).toBe("active")
    await reconcileRecoveries(w.container, T0 + 28 * D + 1)
    expect(row(w)).toMatchObject({ status: "stopped", stop_reason: "order_unpaid" })
  })

  it.each(["active", "stopped", "recovered"])("bounds graph work over a large %s history while reminders are off", async (status) => {
    const w = setup({ settings: { abandoned_enabled: false } })
    for (let i = 0; i < 10_001; i++) {
      const id = `history_${String(i).padStart(5, "0")}`
      w.lifecycle.carts.set(id, { id, cart_id: `cart_${i}`, status, reminders_sent: 1 })
    }
    const graph = (w.container.resolve("query") as { graph: jest.Mock }).graph
    const list = jest.spyOn(w.lifecycle.service, "listAbandonedCarts")
    await run(w)
    expect(list.mock.calls.length).toBeLessThanOrEqual(5)
    expect(graph.mock.calls.length).toBeLessThanOrEqual(12)
    expect(list.mock.calls.length).toBeGreaterThan(0)
    const firstEnd = list.mock.calls.at(-1)![0] as any
    graph.mockClear()
    list.mockClear()
    await run(w)
    expect(list.mock.calls[0][0]).toMatchObject({ id: { $gt: "history_01999" } })
    expect(firstEnd.id.$gt).toBe("history_01499")
    expect(graph.mock.calls.length).toBeLessThanOrEqual(12)
  })

  it("yields after a slow page and resumes after that page in another container", async () => {
    const w = setup()
    for (let i = 0; i < 501; i++) {
      const id = `slow_${String(i).padStart(5, "0")}`
      w.lifecycle.carts.set(id, { id, cart_id: id, status: "active", reminders_sent: 1 })
    }
    const list = jest.spyOn(w.lifecycle.service, "listAbandonedCarts")
    // The first page "takes" just over the budget: the sweep must stop after it, never start a third.
    clock.mockReturnValueOnce(T0).mockReturnValue(T0 + 5_001)
    try {
      await reconcileRecoveries(w.container, T0)
      expect(list).toHaveBeenCalledTimes(2)
    } finally {
      clock.mockReturnValue(frozenNow)
    }
    list.mockClear()
    const restarted = fakeContainer({}, fakeNotificationModule(), {
      emailLifecycle: w.lifecycle.service,
      query: w.container.resolve("query"),
    })
    await reconcileRecoveries(restarted.container, T0)
    expect(list.mock.calls[0][0]).toMatchObject({ id: { $gt: "slow_00499" } })
    // End of history wraps on the next pass, so an earlier cart completed later is revisited.
    w.state.carts.push({ id: "slow_00000", completed_at: ago(0) })
    w.state.links.push({ cart_id: "slow_00000", order_id: "order_late" })
    w.state.orders.push(orderRow({ id: "order_late" }))
    list.mockClear()
    expect(await reconcileRecoveries(restarted.container, T0)).toBe(1)
    expect((list.mock.calls[0][0] as any).id).toBeUndefined()
    expect(w.lifecycle.carts.get("slow_00000")?.status).toBe("recovered")
  })

  it("checkpoints only successful pages, so a failed graph lookup is retried", async () => {
    const w = setup()
    for (let i = 0; i < 501; i++) {
      const id = `retry_${String(i).padStart(5, "0")}`
      w.lifecycle.carts.set(id, { id, cart_id: id, status: "active", reminders_sent: 1 })
    }
    const graph = (w.container.resolve("query") as { graph: jest.Mock }).graph
    const original = graph.getMockImplementation()!
    graph.mockImplementationOnce(original).mockRejectedValueOnce(new Error("lookup unavailable"))
    await expect(reconcileRecoveries(w.container, T0)).rejects.toThrow("lookup unavailable")
    const list = jest.spyOn(w.lifecycle.service, "listAbandonedCarts")
    await reconcileRecoveries(w.container, T0)
    expect(list.mock.calls[0][0]).toMatchObject({ id: { $gt: "retry_00499" } })
  })

  it("finishes a sweep only while holding the shared recovery lock", async () => {
    const w = setup()
    const locking = w.container.resolve("locking") as { execute: jest.Mock }
    locking.execute = jest.fn(async () => { throw new Error("lock busy") })
    const list = jest.spyOn(w.lifecycle.service, "listAbandonedCarts")
    expect(await reconcileRecoveries(w.container, T0)).toBe(0)
    expect(list).not.toHaveBeenCalled()
    expect(locking.execute).toHaveBeenCalledWith("email-lifecycle:recovery-scan", expect.any(Function), { timeout: 1, expire: 900 })
  })

  it.each(["lookup", "row write", "settings initialization"])("does not checkpoint after losing ownership during %s", async (stage) => {
    const w = await reminded()
    for (let i = 0; i < 500; i++) {
      const id = `z_tail_${String(i).padStart(5, "0")}`
      w.lifecycle.carts.set(id, { id, cart_id: id, status: "active", reminders_sent: 1 })
    }
    const controller = new AbortController()
    const locking = w.container.resolve("locking") as { execute: jest.Mock }
    locking.execute = jest.fn(async (_key, job) => job(controller.signal))
    const failure = new Error("recovery lock lost")
    const svc = w.lifecycle.service
    const checkpoint = jest.spyOn(svc, "updateLifecycleSettings")
    const write = jest.spyOn(svc, "updateAbandonedCarts")
    if (stage === "lookup") {
      const graph = (w.container.resolve("query") as { graph: jest.Mock }).graph
      const original = graph.getMockImplementation()!
      graph.mockImplementation(async (args) => {
        const result = await original(args)
        if (args.entity === "order") controller.abort(failure)
        return result
      })
    } else if (stage === "row write") {
      const original = write.getMockImplementation()!
      write.mockImplementation(async (patch) => {
        const result = await original(patch)
        controller.abort(failure)
        return result
      })
    } else {
      jest.spyOn(svc, "listLifecycleSettings").mockResolvedValueOnce([])
      const original = svc.saveSettings
      jest.spyOn(svc, "saveSettings").mockImplementation(async (patch) => {
        const result = await original(patch)
        controller.abort(failure)
        return result
      })
    }
    await expect(reconcileRecoveries(w.container, T0)).rejects.toThrow("recovery lock lost")
    expect(checkpoint.mock.calls.every(([patch]) => !("recovery_scan_cursor" in patch) && patch.recovery_reconcile_failed !== false)).toBe(true)
    if (stage !== "settings initialization") expect((await svc.getSettings()).recovery_reconcile_failed).toBe(true)
    if (stage === "lookup") expect(write).not.toHaveBeenCalled()
    locking.execute = jest.fn(async (_key, job) => job(new AbortController().signal))
    await expect(reconcileRecoveries(w.container, T0)).resolves.toBeGreaterThanOrEqual(0)
    expect(checkpoint.mock.calls.some(([patch]) => "recovery_scan_cursor" in patch)).toBe(true)
  })

  it("finishes a sweep while new reminders arrive, so earlier carts are revisited", async () => {
    const w = setup()
    const add = (prefix: string, count: number) => {
      for (let i = 0; i < count; i++) {
        const id = `${prefix}_${String(i).padStart(5, "0")}`
        w.lifecycle.carts.set(id, { id, cart_id: id, status: "active", reminders_sent: 1 })
      }
    }
    add("initial", 2_001)
    await reconcileRecoveries(w.container, T0)
    w.state.carts.push({ id: "initial_00000", completed_at: ago(0) })
    w.state.links.push({ cart_id: "initial_00000", order_id: "order_newly_paid" })
    w.state.orders.push(orderRow({ id: "order_newly_paid" }))
    let recovered = 0
    for (let pass = 0; pass < 3; pass++) {
      add(`new_${pass}`, 2_100)
      recovered += await reconcileRecoveries(w.container, T0)
    }
    expect(recovered).toBe(1)
    expect(w.lifecycle.carts.get("initial_00000")?.status).toBe("recovered")
  })

  it("resumes beyond 20 pages even while earlier rows change status", async () => {
    const w = await reminded()
    const target = row(w)
    w.lifecycle.carts.delete(target.id)
    target.id = "zz_last"
    target.last_reminder_at = new Date(T0 - 400 * D)
    for (let i = 0; i < 10_001; i++) {
      const id = `page_${String(i).padStart(5, "0")}`
      const cartId = `cart_backlog_${i}`
      w.lifecycle.carts.set(id, { id, cart_id: cartId, status: "active", reminders_sent: 1, last_reminder_at: new Date(T0 - D) })
      // A full page plus one changes status while later pages await the next pass.
      if (i < 501) {
        const orderId = `order_backlog_${i}`
        w.state.carts.push({ id: cartId, completed_at: ago(1) })
        w.state.links.push({ cart_id: cartId, order_id: orderId })
        w.state.orders.push(orderRow({ id: orderId }))
      }
    }
    w.lifecycle.carts.set(target.id, target)
    let recovered = 0
    for (let pass = 0; pass < 6; pass++) {
      recovered += await reconcileRecoveries(w.container, T0)
    }
    expect(recovered).toBe(502)
    expect(target.status).toBe("recovered")
    expect([...w.lifecycle.carts.values()].filter((r) => r.status === "recovered")).toHaveLength(502)
    expect(w.lifecycle.carts.get("page_00500")?.status).toBe("recovered")
  })
})

describe("default audience, age record and greeting (review fixes)", () => {
  it("by default only carts with a valid signed age record AND a confirmed marketing opt-in are reminded", async () => {
    const w = setup({ settings: { abandoned_require_opt_in: true } })
    // not opted in
    expect((await run(w)).sent).toBe(0)
    const pref = await ensurePreference(w.lifecycle.service as never, "buyer@example.test")
    await (w.lifecycle.service as any).updateEmailPreferences({ id: pref.id, marketing: "confirmed" })
    expect((await run(w)).sent).toBe(1)
  })

  it("a cart with no age record, or a forged or copied one, is never mailed even for an opted-in address", async () => {
    const forged = { age_verification: { ...ageMeta("cart_1").age_verification, attested_at: new Date(T0 + 1).toISOString() } }
    const copied = ageMeta("cart_other")
    for (const metadata of [{}, forged, copied, null as never]) {
      const w = setup({ carts: [cartRow({ metadata })] })
      const summary = await run(w)
      expect(summary.sent).toBe(0)
      expect(summary.skipped["skip:no_age_record"]).toBe(1)
    }
  })

  it("with no signing secret nothing can be verified, so nothing is mailed", async () => {
    const w = setup() // signed while the secret still exists
    const saved = process.env.AGE_VERIFICATION_SECRET
    delete process.env.AGE_VERIFICATION_SECRET
    const jwt = process.env.JWT_SECRET
    delete process.env.JWT_SECRET
    try {
      expect((await run(w)).sent).toBe(0)
    } finally {
      process.env.AGE_VERIFICATION_SECRET = saved
      if (jwt !== undefined) process.env.JWT_SECRET = jwt
    }
  })

  it("greets a guest neutrally, never with the buyer-typed shipping name", async () => {
    const w = setup({ carts: [cartRow({ customer: { first_name: "Typed By Buyer", has_account: false }, shipping_address: { first_name: "Typed By Buyer" } })] })
    await run(w)
    expect(w.delivered[0].content.text).toContain("Hi,")
    expect(w.delivered[0].content.text).not.toContain("Typed By Buyer")
  })
})

describe("stop reasons are persisted (review fixes)", () => {
  it("both reminders sent closes the row with max_reminders", async () => {
    const w = setup()
    await run(w)
    await run(w, T0 + 48 * H)
    expect([...w.lifecycle.carts.values()][0]).toMatchObject({ reminders_sent: 2, status: "stopped", stop_reason: "max_reminders" })
  })

  it("unsubscribed, unavailable and crypto-locked are written on a cart that was already reminded", async () => {
    const w = setup()
    await run(w)
    const row = () => [...w.lifecycle.carts.values()][0]
    const later = T0 + 48 * H
    // unsubscribed
    const pref = await ensurePreference(w.lifecycle.service as never, "buyer@example.test")
    await unsubscribePreference(w.container, pref.id)
    await run(w, later)
    expect(row()).toMatchObject({ status: "active", stop_reason: "suppressed" })
    // crypto lock
    await w.lifecycle.suppressions.clear()
    w.state.carts[0].payment_collection = { payment_sessions: [{ provider_id: "pp_crypto_default", status: "pending", data: { tx: { hash: "0x1" } } }] }
    await run(w, later)
    expect(row().stop_reason).toBe("crypto_locked")
  })

  it("ordered another way is written even for a cart never reminded, and closes it", async () => {
    const w = setup({ orders: [{ email: "buyer@example.test", created_at: ago(2) }] })
    await run(w)
    expect([...w.lifecycle.carts.values()][0]).toMatchObject({ status: "stopped", stop_reason: "ordered", reminders_sent: 0 })
  })

  it("send_failed is persisted after 3 failures", async () => {
    const w = setup({ failWith: "provider down" })
    for (const t of [T0, T0 + 1000, T0 + 2000]) await run(w, t)
    expect([...w.lifecycle.carts.values()][0]).toMatchObject({ status: "stopped", stop_reason: "send_failed" })
  })

  it("an informational reason is not written for a cart that was never reminded (no table bloat)", async () => {
    const w = setup({ settings: { abandoned_require_opt_in: true } })
    await run(w)
    expect(w.lifecycle.carts.size).toBe(0)
  })
})

describe("recovery counts the NEW cart the link created (review fixes)", () => {
  it("a restored cart that is completed marks the original reminded cart recovered", async () => {
    const w = setup()
    await run(w)
    const row = [...w.lifecycle.carts.values()][0]
    await (w.lifecycle.service as any).updateAbandonedCarts({ id: row.id, restored_cart_id: "cart_new" })
    w.state.carts.push(cartRow({ id: "cart_new", completed_at: ago(0) }))
    w.state.links.push({ cart_id: "cart_new", order_id: "order_9" })
    w.state.orders.push(orderRow({ id: "order_9", total: 12, item_subtotal: 10 }))
    expect(await reconcileRecoveries(w.container, T0)).toBe(1)
    expect(row).toMatchObject({ status: "recovered", recovered_order_id: "order_9", recovered_value_cents: 1000 })
  })
})

describe("scheduled recovery health", () => {
  it("persists a failure across requests, then clears it only after a successful sweep", async () => {
    const w = setup({ settings: { abandoned_enabled: false } })
    const list = w.lifecycle.service.listAbandonedCarts
    w.lifecycle.service.listAbandonedCarts = async () => { throw new Error("synthetic recovery failure") }
    await run(w)
    expect(await w.lifecycle.service.getSettings()).toMatchObject({ recovery_reconcile_failed: true })
    expect((await w.lifecycle.service.getSettings()).recovery_checked_at).toBeUndefined()
    w.lifecycle.service.listAbandonedCarts = list
    await run(w)
    expect(await w.lifecycle.service.getSettings()).toMatchObject({ recovery_reconcile_failed: false, recovery_checked_at: new Date(T0) })
  })
})
