import { loadProductStock } from "../../inventory/low-stock/run"

jest.mock("../../inventory/low-stock/run", () => ({ loadProductStock: jest.fn() }))

import { REORDER_REMINDER_TEMPLATE } from "../../../modules/email/templates"
import { config, fakeContainer, fakeNotificationModule } from "../../email/__tests__/fakes"
import { fakeLifecycleService } from "../../email/__tests__/lifecycle-fakes"
import { defaultOrderCounts, defaultOrderFacts, ORDER_PAGE, runReorderReminders } from "../reorder-runner"
import { DAY_MS } from "../rules"
import type { OrderFact } from "../reorder"

beforeAll(() => {
  process.env.EMAIL_TOKEN_SECRET = "unit-test-secret-0123456789"
})
afterAll(() => {
  delete process.env.EMAIL_TOKEN_SECRET
})

const NOW = Date.UTC(2026, 9, 17, 12, 0, 0)
const daysAgo = (n: number) => NOW - n * DAY_MS

const PRODUCT = { id: "prod_flower", title: "Example Flower", handle: "example-flower", status: "published", sales_channels: [{ id: "sc_store" }] }

// Two paid orders 30 days apart; the last one was 27 days ago, so the next is due in about 3 days.
const ORDERS: OrderFact[] = [
  { status: "completed", paid: true, placedAtMs: daysAgo(57), lines: [{ productId: PRODUCT.id, variantId: "var_eighth" }] },
  { status: "completed", paid: true, placedAtMs: daysAgo(27), lines: [{ productId: PRODUCT.id, variantId: "var_eighth" }] },
]

function world(opts: { enabled?: boolean; provider?: "sendgrid" | "none"; marketing?: "confirmed" | "none"; reorder?: boolean } = {}) {
  const lifecycle = fakeLifecycleService({ reorder_reminders_enabled: opts.enabled ?? true } as never)
  lifecycle.prefs.set("emlp_1", {
    id: "emlp_1",
    email: "buyer@example.com",
    customer_id: "cus_1",
    marketing: opts.marketing ?? "confirmed",
    cart_reminders: true,
    stock_alerts: true,
    reorder_reminders: opts.reorder ?? true,
  })
  const notification = fakeNotificationModule()
  const query = {
    graph: jest.fn(async ({ entity }: { entity: string }) => ({
      data: entity === "product" ? [PRODUCT] : entity === "store" ? [{ default_sales_channel_id: "sc_store" }] : [],
    })),
  }
  const w = fakeContainer({}, notification, { emailLifecycle: lifecycle.service, query })
  return {
    container: w.container,
    cfg: config(opts.provider ? { provider: opts.provider } : {}),
    notification,
    lifecycle,
  }
}

const deps = (units: number | null = 4) => ({
  orderCounts: async (_c: unknown, ids: string[]) => new Map(ids.map((id) => [id, { total: 2, recent: 2 }])),
  orderFacts: async () => ORDERS,
  sellableSizes: async () => new Map([["var_eighth", units]]),
})

describe("reorder reminders", () => {
  it("are off by default: nothing is sent while the switch is off", async () => {
    const w = world({ enabled: false })
    const out = await runReorderReminders(w.container, w.cfg, NOW, deps())
    expect(out).toEqual({ status: "disabled", checked: 0, sent: 0, skipped: {} })
    expect(w.notification.delivered).toHaveLength(0)
  })

  it("send one reminder, with the product link, to a confirmed subscriber whose product is due and in stock", async () => {
    const w = world()
    const out = await runReorderReminders(w.container, w.cfg, NOW, deps())
    expect(out.sent).toBe(1)
    const mail = w.notification.delivered[0]
    expect(mail.template).toBe(REORDER_REMINDER_TEMPLATE)
    expect(mail.content.subject).toBe("Your Rapid Fire reorder reminder")
    expect(mail.content.html).toContain("/us/products/example-flower")
    // the one-tap reorder route: the orders page, where each order has the Reorder button
    expect(mail.content.html).toContain("/us/account/orders")
    expect(mail.content.text).toContain("/us/account/orders")
    expect(mail.content.text).toMatch(/unsubscribe/i)
  })

  it("send at most one reminder per customer in seven days", async () => {
    const w = world()
    await runReorderReminders(w.container, w.cfg, NOW, deps())
    const again = await runReorderReminders(w.container, w.cfg, NOW + 3_600_000, deps())
    expect(again.sent).toBe(0)
    expect(again.skipped.cooldown).toBe(1)
    expect(w.notification.delivered).toHaveLength(1)
  })

  it("never go to a customer without confirmed marketing consent or with the switch off", async () => {
    const unconfirmed = world({ marketing: "none" })
    expect((await runReorderReminders(unconfirmed.container, unconfirmed.cfg, NOW, deps())).checked).toBe(0)
    expect(unconfirmed.notification.delivered).toHaveLength(0)

    const optedOut = world({ reorder: false })
    expect((await runReorderReminders(optedOut.container, optedOut.cfg, NOW, deps())).checked).toBe(0)
    expect(optedOut.notification.delivered).toHaveLength(0)
  })

  it("are not sent for a sold-out product", async () => {
    const w = world()
    const out = await runReorderReminders(w.container, w.cfg, NOW, deps(0))
    expect(out.sent).toBe(0)
    expect(out.skipped.out_of_stock).toBe(1)
  })

  it.each([[0, 5], [5, 0], [null, 5], [5, null], [2, 5], [5, 2]])(
    "combines kit components %p and %p before claiming the size is in stock",
    async (first, second) => {
      const w = world()
      jest.mocked(loadProductStock).mockResolvedValue({
        items: [first, second].map((units) => ({ sizes: [{ variant_id: "var_eighth", purchasable_units: units }] })),
      } as never)
      const { sellableSizes: _override, ...defaultStockDeps } = deps()
      const out = await runReorderReminders(w.container, w.cfg, NOW, defaultStockDeps)
      const available = typeof first === "number" && first > 0 && typeof second === "number" && second > 0
      expect(out.sent).toBe(available ? 1 : 0)
      expect(w.notification.delivered).toHaveLength(available ? 1 : 0)
      if (!available) expect(out.skipped.out_of_stock).toBe(1)
    }
  )

  it.each([
    { sales_channels: [], channelId: "sc_store" },
    { sales_channels: [{ id: "sc_other" }], channelId: "sc_store" },
    { sales_channels: undefined, channelId: "sc_store" },
    { sales_channels: PRODUCT.sales_channels, channelId: null },
    { sales_channels: PRODUCT.sales_channels, channelId: undefined },
  ])("never advertises a product without confirmed store channel membership (%p)", async ({ sales_channels, channelId }) => {
    const w = world()
    const query = w.container.resolve("query") as { graph: jest.Mock }
    query.graph.mockImplementation(async ({ entity }) => ({
      data: entity === "product" ? [{ ...PRODUCT, sales_channels }] : [{ default_sales_channel_id: channelId }],
    }))
    const out = await runReorderReminders(w.container, w.cfg, NOW, deps())
    expect(out.sent).toBe(0)
    expect(w.notification.delivered).toHaveLength(0)
  })

  it("are not sent to a suppressed address", async () => {
    const w = world()
    w.lifecycle.suppressions.set("sup_1", { id: "sup_1", email: "buyer@example.com", reason: "unsubscribed" })
    const out = await runReorderReminders(w.container, w.cfg, NOW, deps())
    expect(out.sent).toBe(0)
    expect(out.skipped.suppressed).toBe(1)
  })

  it("send nothing without a configured provider", async () => {
    const w = world({ provider: "none" })
    const out = await runReorderReminders(w.container, w.cfg, NOW, deps())
    expect(out.sent).toBe(0)
    expect(w.notification.delivered).toHaveLength(0)
  })

  it("never remind about a cancelled order", async () => {
    const w = world()
    const cancelled: OrderFact[] = [
      ...ORDERS.slice(0, 1),
      { ...ORDERS[1], status: "canceled" },
    ]
    const out = await runReorderReminders(w.container, w.cfg, NOW, { ...deps(), orderFacts: async () => cancelled })
    expect(out.sent).toBe(0)
    expect(out.skipped.not_due).toBe(1)
  })

  it("reach every subscriber however many there are, in pages, and skip customers with under two orders", async () => {
    const w = world()
    for (let i = 2; i <= 5; i += 1) {
      w.lifecycle.prefs.set(`emlp_${i}`, {
        id: `emlp_${i}`,
        email: `person${i}@example.com`,
        customer_id: `cus_${i}`,
        marketing: "confirmed",
        cart_reminders: true,
        stock_alerts: true,
        reorder_reminders: true,
      })
    }
    const out = await runReorderReminders(w.container, w.cfg, NOW, {
      ...deps(),
      pageSize: 2,
      orderCounts: async (_c, ids) => new Map(ids.map((id) => [id, { total: id === "cus_5" ? 1 : 2, recent: 1 }])),
    })
    expect(out.checked).toBe(5)
    expect(out.sent).toBe(4)
    expect(out.skipped.not_due).toBe(1)
  })

  it("does not describe itself as a one-tap reorder: the button opens the product and the orders page is a plain link", async () => {
    const w = world()
    await runReorderReminders(w.container, w.cfg, NOW, deps())
    const mail = w.notification.delivered[0]
    expect(mail.content.html).not.toMatch(/reorder from/i)
    expect(mail.content.text).toContain("/us/products/example-flower")
    expect(mail.content.text).toContain("/us/account/orders")
  })
})

describe("reading a customer's orders", () => {
  it("loads server-owned import identity and ignores forged payment metadata in a purchase rhythm", async () => {
    const rows = [57, 27].map((ago, i) => ({
      id: `order_${i}`, status: "completed", created_at: new Date(daysAgo(ago)),
      custom_display_id: i === 0 ? "42" : null,
      metadata: { legacy_payment: { status: "completed" }, legacy_order_id: "legacy_42", legacy_order_number: "42" },
      payment_collections: [{ status: "authorized" }],
      items: [{ product_id: PRODUCT.id, variant_id: "var_eighth" }],
    }))
    const graph = jest.fn(async ({ fields }) => ({
      data: rows.map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => fields.some((f: string) => f.split(".")[0] === key)))),
    }))
    const facts = await defaultOrderFacts({ resolve: () => ({ graph }) } as never, "cus_1")
    expect(facts.map((fact) => fact.paid)).toEqual([true, false])
    const w = world()
    expect((await runReorderReminders(w.container, w.cfg, NOW, { ...deps(), orderFacts: async () => facts })).sent).toBe(0)
  })

  it("reads every order, oldest first, in pages, so a heavy buyer's rhythm is not read from a subset", async () => {
    const total = ORDER_PAGE * 2 + 50
    const all = Array.from({ length: total }, (_, i) => ({
      id: `order_${i}`,
      status: "completed",
      created_at: new Date(NOW - (total - i) * DAY_MS).toISOString(),
      metadata: {},
      payment_collections: [{ status: "completed" }],
      items: [{ product_id: "prod_flower", variant_id: "var_eighth" }],
    }))
    const calls: Array<{ skip: number; order: unknown }> = []
    const query = {
      graph: jest.fn(async (input: any) => {
        calls.push({ skip: input.pagination.skip, order: input.pagination.order })
        return { data: all.slice(input.pagination.skip, input.pagination.skip + input.pagination.take) }
      }),
    }
    const facts = await defaultOrderFacts({ resolve: () => query } as never, "cus_1")
    expect(facts).toHaveLength(total)
    expect(facts[0].placedAtMs).toBeLessThan(facts[total - 1].placedAtMs)
    expect(calls.map((c) => c.skip)).toEqual([0, ORDER_PAGE, ORDER_PAGE * 2])
    expect(calls[0].order).toEqual({ created_at: "ASC", id: "ASC" })
  })
})

describe("the cheap gate before the full order read", () => {
  it("does not read a customer's orders in full when no order is recent enough to be part of a rhythm", async () => {
    const w = world()
    const orderFacts = jest.fn(async () => ORDERS)
    let asked: number | undefined
    const out = await runReorderReminders(w.container, w.cfg, NOW, {
      ...deps(),
      orderFacts,
      orderCounts: async (_c, ids, since) => {
        asked = since
        return new Map(ids.map((id) => [id, { total: 3, recent: 0 }]))
      },
    })
    expect(orderFacts).not.toHaveBeenCalled()
    expect(out.skipped.not_due).toBe(1)
    expect(out.sent).toBe(0)
    expect(asked).toBe(NOW - 366 * DAY_MS)
  })

  it("tallies orders per customer from ids and dates only, split at the cut-off", async () => {
    const rows = [
      { customer_id: "cus_1", created_at: new Date(NOW - 10 * DAY_MS) },
      { customer_id: "cus_1", created_at: new Date(NOW - 500 * DAY_MS) },
      { customer_id: "cus_2", created_at: new Date(NOW - 500 * DAY_MS) },
    ]
    const query = { graph: jest.fn(async () => ({ data: rows })) }
    const out = await defaultOrderCounts({ resolve: () => query } as never, ["cus_1", "cus_2"], NOW - 366 * DAY_MS)
    expect(out.get("cus_1")).toEqual({ total: 2, recent: 1 })
    expect(out.get("cus_2")).toEqual({ total: 1, recent: 0 })
    expect((query.graph.mock.calls[0] as any)[0].fields).toEqual(["id", "customer_id", "created_at"])
  })

  it("the job holds a lock so two processes never run it together", () => {
    const src = require("fs").readFileSync(require("path").join(__dirname, "../../../jobs/reorder-reminders.ts"), "utf8")
    expect(src).toContain("runExclusive(")
  })
})
