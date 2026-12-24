import OrderModuleService from "@medusajs/order/dist/services/order-module-service"
import { handlePasswordReset } from "../account-emails"
import {
  handleOrderCanceled,
  handleOrderPlaced,
  handlePaymentCaptured,
  handleShipmentCreated,
} from "../order-emails"
import { sendEmail } from "../send"
import { notifyStaffAction } from "../staff-alerts"
import {
  CASHAPP_SESSION,
  config,
  CRYPTO_SESSION,
  fakeContainer,
  fakeNotificationModule,
  rawOrder,
} from "./fakes"

const subjects = (delivered: { content: { subject: string } }[]) => delivered.map((d) => d.content.subject)

// What the Convex importer writes: custom_display_id = old order number, mirrored in metadata.
const importedOrder = (extra: Parameters<typeof rawOrder>[0] = {}) =>
  rawOrder({
    custom_display_id: "1001",
    metadata: { legacy_order_id: "k57abc", legacy_order_number: "1001", legacy_source: "convex" },
    ...extra,
  })

describe("order.placed", () => {
  it("sends one confirmation and one alert per staff recipient", async () => {
    const world = fakeContainer({ orders: [rawOrder()] })
    await handleOrderPlaced(world.container, "order_01TEST", config())

    expect(world.delivered).toHaveLength(3)
    const customer = world.delivered.find((d) => d.template === "order-confirmation")!
    expect(customer.to).toBe("buyer@example.test")
    expect(customer.content.subject).toBe("Order #1042 confirmed")
    expect(customer.content.text).toContain("Blue Dream Pre-roll")
    expect(customer.content.text).toContain("$56.99")
    const staff = world.delivered.filter((d) => d.template === "staff-new-order")
    expect(staff.map((s) => s.to).sort()).toEqual(["ops@example.test", "owner@example.test"])
    expect(staff[0].content.text).toContain("https://api.example.test/app/orders/order_01TEST")
  })

  it("is idempotent: replaying the event sends nothing more", async () => {
    const world = fakeContainer({ orders: [rawOrder()] })
    await handleOrderPlaced(world.container, "order_01TEST", config())
    await handleOrderPlaced(world.container, "order_01TEST", config())
    await handleOrderPlaced(world.container, "order_01TEST", config())
    expect(world.delivered).toHaveLength(3)
    expect(world.module.createNotifications).toHaveBeenCalledTimes(9)
  })

  it("uses a stable idempotency key per order and per recipient, without the address in it", async () => {
    const world = fakeContainer({ orders: [rawOrder()] })
    await handleOrderPlaced(world.container, "order_01TEST", config())
    const keys = world.delivered.map((d) => d.idempotency_key)
    expect(new Set(keys).size).toBe(3)
    expect(keys).toContain("order-confirmation:order_01TEST")
    expect(keys.join(" ")).not.toContain("@")
  })

  it("never emails imported (legacy) orders", async () => {
    const world = fakeContainer({ orders: [importedOrder()] })
    await handleOrderPlaced(world.container, "order_01TEST", config())
    expect(world.delivered).toHaveLength(0)
  })

  it("L1: legacy_* keys a buyer put in cart metadata do not silence the emails", async () => {
    // Cart metadata is buyer-writable and is copied into the order's metadata.
    const forged = rawOrder({
      metadata: { legacy_order_id: "abc", legacy_order_number: "1042", legacy_source: "convex", legacy_payment: {} },
    })
    const world = fakeContainer({ orders: [forged] })
    await handleOrderPlaced(world.container, "order_01TEST", config())
    expect(world.delivered).toHaveLength(3)
    // custom_display_id that does not match the legacy number is not an import either.
    const mismatch = fakeContainer({ orders: [importedOrder({ custom_display_id: "9999" })] })
    await handleOrderPlaced(mismatch.container, "order_01TEST", config())
    expect(mismatch.delivered).toHaveLength(3)
  })

  describe("H1: throttles for unpaid Cash App orders only", () => {
    const cashAppOrder = (id: string) => {
      const order = rawOrder({ id })
      order.payment_collections![0]!.payment_sessions = [CASHAPP_SESSION]
      return order
    }
    const paidOrder = (id: string) =>
      rawOrder({
        id,
        payment_collections: [
          { status: "completed", payments: [{ provider_id: "pp_crypto_default", captured_at: "2026-10-11T03:00:00.000Z", data: {} }], payment_sessions: [] },
        ],
      })

    it("sends at most 5 unpaid Cash App confirmations per recipient per hour, never fewer for paid orders", async () => {
      const orders = [...Array.from({ length: 7 }, (_, i) => cashAppOrder(`order_ca_${i}`)), paidOrder("order_paid")]
      const world = fakeContainer({ orders })
      for (const order of orders) {
        await handleOrderPlaced(world.container, order.id, config({ staffRecipients: [] }))
      }
      const confirmations = world.delivered.filter((d) => d.template === "order-confirmation")
      expect(confirmations.map((d) => d.idempotency_key)).toEqual([
        ...Array.from({ length: 5 }, (_, i) => `order-confirmation:order_ca_${i}`),
        "order-confirmation:order_paid",
      ])
      const logged = world.logs.map((l) => l.message).join("\n")
      expect(logged).toMatch(/throttled: order confirmation for unpaid Cash App order order_ca_5/)
      expect(logged).not.toContain("buyer@example.test")
    })

    it("pauses staff alerts for unpaid Cash App orders after 60 an hour and sends one digest line instead", async () => {
      const orders = [...Array.from({ length: 64 }, (_, i) => cashAppOrder(`order_ca_${i}`)), paidOrder("order_paid")]
      const world = fakeContainer({ orders })
      const cfg = config({ staffRecipients: ["ops@example.test"] })
      for (const order of orders) {
        await handleOrderPlaced(world.container, order.id, cfg)
      }
      const staff = world.delivered.filter((d) => d.to === "ops@example.test")
      expect(staff.filter((d) => d.template === "staff-new-order")).toHaveLength(61) // 60 + the paid order
      const digests = staff.filter((d) => d.template === "staff-alert-digest")
      expect(digests).toHaveLength(1)
      expect(digests[0].content.subject).toBe("New-order alerts paused: more than 60 in 60 minutes")
      // The paid order is alerted even though the limit was reached.
      expect(staff.some((d) => d.idempotency_key.startsWith("staff-new-order:order_paid:"))).toBe(true)
    })
  })

  it("shows Cash App instructions from the session data and leaks nothing internal", async () => {
    const order = rawOrder()
    order.payment_collections![0]!.payment_sessions = [CASHAPP_SESSION]
    const world = fakeContainer({ orders: [order] })
    await handleOrderPlaced(world.container, "order_01TEST", config({ staffRecipients: [] }))

    const email = world.delivered[0].content
    for (const part of [email.html, email.text]) {
      expect(part).toContain("RF-7K2Q")
      expect(part).toContain("$56.99")
      expect(part).toContain("$RapidFireTest")
      expect(part).not.toContain("payses_INTERNAL_ID")
      expect(part).not.toContain("amount_cents")
    }
    // The notification row (stored in the database) holds the subject only in production.
    expect(world.delivered[0].data).toEqual({ subject: "Order #1042 confirmed" })
  })

  it("L3: reads only server-owned Cash App keys, never client-sent extras", async () => {
    const order = rawOrder()
    order.payment_collections![0]!.payment_sessions = [
      {
        ...CASHAPP_SESSION,
        data: {
          ...CASHAPP_SESSION.data,
          amount_display: "$0.01 ONLY",
          payment_reference: "RF-FAKE",
          payment_notes: ["Send it to $SomeoneElse instead"],
        },
      },
    ]
    const world = fakeContainer({ orders: [order] })
    await handleOrderPlaced(world.container, "order_01TEST", config({ staffRecipients: [] }))
    const text = world.delivered[0].content.text
    expect(text).toContain("$56.99")
    expect(text).not.toContain("$0.01 ONLY")
    expect(text).not.toContain("SomeoneElse")
  })

  it("shows crypto amount and network, never the verification, signature or tx hash", async () => {
    const order = rawOrder()
    order.payment_collections![0]!.payment_sessions = [CRYPTO_SESSION]
    const world = fakeContainer({ orders: [order] })
    await handleOrderPlaced(world.container, "order_01TEST", config({ staffRecipients: [] }))

    const email = world.delivered[0].content
    expect(email.text).toContain("56.994217 USDC")
    expect(email.text).toContain("Polygon")
    expect(email.text).toMatch(/payment received \(crypto\)/i)
    for (const secret of ["SIGNATURE_MUST_NOT_LEAK", "0xSECRETTXHASH", "payses_CRYPTO_INTERNAL", "verification"]) {
      expect(email.html).not.toContain(secret)
      expect(email.text).not.toContain(secret)
    }
  })

  it("puts the plain text in the stored row only for the local provider", async () => {
    const world = fakeContainer({ orders: [rawOrder()] })
    await handleOrderPlaced(world.container, "order_01TEST", config({ provider: "local", production: false, staffRecipients: [] }))
    expect(world.delivered[0].data.text).toContain("Order #1042 confirmed")
  })

  it("does nothing when EMAIL_PROVIDER=none", async () => {
    const world = fakeContainer({ orders: [rawOrder()] })
    await handleOrderPlaced(world.container, "order_01TEST", config({ provider: "none" }))
    expect(world.module.createNotifications).not.toHaveBeenCalled()
  })

  it("gates real providers to the allowlist outside production", async () => {
    const world = fakeContainer({ orders: [rawOrder()] })
    await handleOrderPlaced(
      world.container,
      "order_01TEST",
      config({ production: false, devAllowlist: ["ops@example.test"] })
    )
    expect(world.delivered.map((d) => d.to)).toEqual(["ops@example.test"])
  })

  it("does not throw when loading the order fails, and logs it", async () => {
    const world = fakeContainer({ orders: [rawOrder()] })
    world.query.graph.mockRejectedValue(new Error("db down"))
    await expect(handleOrderPlaced(world.container, "order_01TEST", config())).resolves.toBeUndefined()
    expect(world.logs.some((l) => l.level === "error" && l.message.includes("db down"))).toBe(true)
  })

  it("does not throw when the provider fails, and logs one greppable FAILED line", async () => {
    const failing = fakeNotificationModule({ failWith: "provider 500" })
    const world = fakeContainer({ orders: [rawOrder()] }, failing)
    await expect(handleOrderPlaced(world.container, "order_01TEST", config({ staffRecipients: [] }))).resolves.toBeUndefined()
    expect(world.logs.some((l) => l.message.startsWith("[email] FAILED"))).toBe(true)
    expect(world.delivered).toHaveLength(0)
  })

  it("does not log recipient addresses", async () => {
    const world = fakeContainer({ orders: [rawOrder()] })
    await handleOrderPlaced(world.container, "order_01TEST", config())
    expect(JSON.stringify(world.logs)).not.toMatch(/@example\.test/)
  })
})

describe("sendEmail", () => {
  it("skips an invalid recipient and never throws", async () => {
    const world = fakeContainer()
    const rendered = { subject: "s", preheader: "p", html: "<p>x</p>", text: "x" }
    const result = await sendEmail(
      world.container,
      { to: "not-an-email", template: "t", rendered, idempotencyKey: "k", trigger: "test" },
      config()
    )
    expect(result.status).toBe("skipped")
    expect(world.module.createNotifications).not.toHaveBeenCalled()
  })

  it("reports a duplicate when the key was already used", async () => {
    const world = fakeContainer()
    const rendered = { subject: "s", preheader: "p", html: "<p>x</p>", text: "x" }
    const input = { to: "a@example.test", template: "t", rendered, idempotencyKey: "same", trigger: "test" }
    expect((await sendEmail(world.container, input, config())).status).toBe("sent")
    expect(await sendEmail(world.container, input, config())).toEqual({ status: "skipped", reason: "duplicate" })
  })
})

describe("sendEmail concurrency", () => {
  it("treats the module's unique-key conflict as a duplicate, not a failure", async () => {
    const world = fakeContainer()
    world.module.createNotifications.mockRejectedValueOnce(
      new Error("Notification with idempotency_key: order-shipped:ful_1, already exists.")
    )
    const rendered = { subject: "s", preheader: "p", html: "<p>x</p>", text: "x" }
    const result = await sendEmail(
      world.container,
      { to: "a@example.test", template: "t", rendered, idempotencyKey: "k", trigger: "test" },
      config()
    )
    expect(result).toEqual({ status: "skipped", reason: "duplicate" })
    expect(world.logs.some((l) => l.level === "error")).toBe(false)
  })
})

describe("order.canceled", () => {
  it("emails the customer once", async () => {
    const world = fakeContainer({ orders: [rawOrder({ status: "canceled" })] })
    await handleOrderCanceled(world.container, "order_01TEST", config())
    await handleOrderCanceled(world.container, "order_01TEST", config())
    expect(subjects(world.delivered)).toEqual(["Order #1042 was cancelled"])
  })

  it("skips imported orders", async () => {
    const world = fakeContainer({ orders: [importedOrder()] })
    await handleOrderCanceled(world.container, "order_01TEST", config())
    expect(world.delivered).toHaveLength(0)
  })
})

describe("payment.captured", () => {
  const payment = (extra: Record<string, unknown> = {}) => ({
    id: "pay_01",
    amount: { numeric_: 56.99 },
    currency_code: "usd",
    provider_id: "pp_cashapp_default",
    captured_at: "2026-10-11T09:00:00.000Z",
    captured_by: "user_01",
    payment_collection: { order: { id: "order_01TEST" } },
    ...extra,
  })

  it("sends 'payment received' once for a payment confirmed after checkout", async () => {
    const world = fakeContainer({ orders: [rawOrder()], payments: [payment()] })
    await handlePaymentCaptured(world.container, "pay_01", config())
    await handlePaymentCaptured(world.container, "pay_01", config())
    expect(subjects(world.delivered)).toEqual(["Payment received for order #1042"])
    expect(world.delivered[0].content.text).toContain("$56.99")
    expect(world.delivered[0].content.text).toContain("Cash App")
  })

  it("skips a capture made at checkout (the confirmation already covers it)", async () => {
    const world = fakeContainer({
      orders: [rawOrder()],
      payments: [payment({ captured_at: "2026-10-11T03:00:30.000Z" })],
    })
    await handlePaymentCaptured(world.container, "pay_01", config())
    expect(world.delivered).toHaveLength(0)
  })

  it("skips payments recorded by the Convex import and legacy orders", async () => {
    const imported = fakeContainer({
      orders: [rawOrder()],
      payments: [payment({ captures: [{ created_by: "convex-import" }] })],
    })
    await handlePaymentCaptured(imported.container, "pay_01", config())
    const legacy = fakeContainer({ orders: [importedOrder()], payments: [payment()] })
    await handlePaymentCaptured(legacy.container, "pay_01", config())
    expect(imported.delivered).toHaveLength(0)
    expect(legacy.delivered).toHaveLength(0)
  })

  it("L2: reads the import marker from captures.created_by (payments have no captured_by)", async () => {
    // A staff capture is still announced, whatever a stray captured_by says.
    const staff = fakeContainer({
      orders: [rawOrder()],
      payments: [payment({ captured_by: undefined, captures: [{ created_by: "user_01" }] })],
    })
    await handlePaymentCaptured(staff.container, "pay_01", config())
    expect(staff.delivered).toHaveLength(1)
    const [[args]] = staff.query.graph.mock.calls.filter(([a]: any[]) => a.entity === "payment") as any[]
    expect(args.fields).toContain("captures.created_by")
    expect(args.fields).not.toContain("captured_by")
  })

  it("ignores a payment that is not attached to an order", async () => {
    const world = fakeContainer({ orders: [rawOrder()], payments: [payment({ payment_collection: { order: null } })] })
    await handlePaymentCaptured(world.container, "pay_01", config())
    expect(world.delivered).toHaveLength(0)
  })
})

describe("shipment.created", () => {
  const shipmentOrder = () => rawOrder({ items: [
    { id: "item_first", product_title: "First product", quantity: 2, detail: { quantity: 2 } },
    { id: "item_second", product_title: "Second product", quantity: 1, detail: { quantity: 1 } },
  ] })
  const fulfillment = {
    id: "ful_01",
    items: [{ line_item_id: "item_first", quantity: 2 }, { line_item_id: "item_second", quantity: 1 }],
    labels: [{ tracking_number: "TRACK123", tracking_url: "https://carrier.example.test/t/TRACK123" }],
    order: { id: "order_01TEST" },
  }

  // These fixtures use purchased units directly unless a kit snapshot is supplied explicitly.
  const shipmentContainer = (world: Parameters<typeof fakeContainer>[0], recorded?: Array<{ details: { reference_id: string; quantity: unknown } }>) => {
    const orderChangeActions = (world?.fulfillments ?? []).flatMap((shipment) =>
      (recorded ?? (shipment.items ?? []).map((item: { line_item_id: string; quantity: unknown }) => ({
        details: { reference_id: item.line_item_id, quantity: item.quantity },
      }))).map((action: { details: { reference_id: string; quantity: unknown } }) => ({
        ...action, order_id: shipment.order.id, action: "FULFILL_ITEM", reference: "fulfillment",
        reference_id: shipment.id, applied: true,
      })))
    return fakeContainer({ ...world, orderChangeActions })
  }

  it("sends the tracking email once", async () => {
    const world = shipmentContainer({ orders: [shipmentOrder()], fulfillments: [fulfillment] })
    await handleShipmentCreated(world.container, { id: "ful_01" }, config())
    await handleShipmentCreated(world.container, { id: "ful_01" }, config())
    expect(subjects(world.delivered)).toEqual(["Order #1042 has shipped"])
    expect(world.delivered[0].content.text).toContain("TRACK123")
    expect(world.delivered[0].content.text).toContain("2 x First product")
    expect(world.delivered[0].content.text).toContain("1 x Second product")
  })

  it("reads every matching purchased-unit action through the installed order service contract", async () => {
    expect(typeof OrderModuleService.prototype.listOrderChangeActions).toBe("function")
    const aliases = [OrderModuleService.prototype.__joinerConfig().alias ?? []].flat().flatMap((alias) => alias.name)
    expect(aliases).toContain("order")
    expect(aliases).not.toContain("order_change_action")
    const items = Array.from({ length: 20 }, (_, index) => ({
      id: `item_${index}`, product_title: `Product ${index}`, quantity: 1, detail: { quantity: 1 },
    }))
    const order = rawOrder({ email: "buyer@example.com", customer: null, shipping_address: null, items,
      payment_collections: [{ status: "completed", payments: [{ captured_at: "2026-11-16T00:00:00.000Z" }] }],
    })
    const actions = items.map((item) => ({
      order_id: order.id, reference: "fulfillment", reference_id: fulfillment.id,
      action: "FULFILL_ITEM", applied: true, details: { reference_id: item.id, quantity: 1 },
    }))
    const world = fakeContainer({ orders: [order], fulfillments: [{ ...fulfillment,
      items: items.map((item) => ({ line_item_id: item.id, quantity: 1 })),
    }], orderChangeActions: [
      ...[
        { order_id: "order_other" }, { reference: "return" }, { reference_id: "ful_other" },
        { action: "SHIP_ITEM" }, { applied: false }, { applied: undefined },
      ].map((filter) => ({ ...actions[0], ...filter })),
      ...actions,
    ] })

    expect(await handleShipmentCreated(world.container, { id: fulfillment.id }, config())).toBe("sent")
    expect(world.order.listOrderChangeActions).toHaveBeenCalledWith({
      reference: "fulfillment", reference_id: fulfillment.id,
    }, { select: ["details", "order_id", "action", "applied"], take: null })
    expect(world.query.graph.mock.calls.some(([args]) => args.entity === "order_change_action")).toBe(false)
    expect(world.delivered).toHaveLength(1)
    for (const item of items) expect(world.delivered[0].content.text).toContain(`1 x ${item.product_title}`)
    expect(world.delivered[0].content.subject).toBe("Order #1042 has shipped")
  })

  it("lists only the shipped unit, with partial-shipment wording in HTML and text", async () => {
    const world = shipmentContainer({ orders: [shipmentOrder()], fulfillments: [{
      ...fulfillment, items: [{ line_item_id: "item_first", quantity: { value: "1" } }],
    }] })
    await handleShipmentCreated(world.container, { id: "ful_01" }, config())
    expect(world.delivered).toHaveLength(1)
    const mail = world.delivered[0].content
    expect(mail.subject).toBe("Part of order #1042 has shipped")
    for (const body of [mail.html, mail.text]) {
      expect(body).toContain("1 x First product")
      expect(body).not.toContain("2 x First product")
      expect(body).not.toContain("Second product")
      expect(body).toContain("Part of your order")
      expect(body).toContain("TRACK123")
    }
    const reads = world.query.graph.mock.calls.map(([args]) => args) as Array<{ entity: string; fields: string[] }>
    expect(reads.filter((args) => args.entity === "fulfillment").at(-1)?.fields).toEqual(expect.arrayContaining([
      "items.line_item_id", "items.quantity",
    ]))
    expect(reads.find((args) => args.entity === "order")?.fields).toEqual(expect.arrayContaining([
      "items.id", "items.detail.quantity",
    ]))
  })

  it("keeps each package tied to its own items and quantities on retries", async () => {
    const world = shipmentContainer({ orders: [shipmentOrder()], fulfillments: [
      { ...fulfillment, items: [{ line_item_id: "item_first", quantity: 1 }] },
      { ...fulfillment, id: "ful_02", labels: [{ tracking_number: "TRACK456" }],
        items: [{ line_item_id: "item_second", quantity: 1 }, { line_item_id: "item_first", quantity: 1 }] },
    ] })
    for (const id of ["ful_01", "ful_02", "ful_01"]) {
      await handleShipmentCreated(world.container, { id }, config())
    }
    expect(world.delivered).toHaveLength(2)
    expect(world.delivered[0].content.text).not.toContain("Second product")
    expect(world.delivered[1].content.text).toContain("1 x Second product")
    expect(world.delivered[1].content.text).toContain("1 x First product")
    expect(world.delivered[1].content.text).not.toContain("2 x First product")
    expect(world.delivered[1].content.text).toContain("TRACK456")
  })

  it("does not substitute the full order when fulfillment contents cannot be matched", async () => {
    const world = shipmentContainer({ orders: [shipmentOrder()], fulfillments: [{
      ...fulfillment, items: [{ line_item_id: "item_missing", quantity: 1 }],
    }] })
    await handleShipmentCreated(world.container, { id: "ful_01" }, config())
    expect(world.delivered).toHaveLength(0)
    expect(world.logs.some((log) => /shipment contents/.test(log.message))).toBe(true)
  })

  it.each([
    { items: [] },
    { items: [{ line_item_id: "item_first", quantity: 0 }] },
    { items: [{ line_item_id: "item_first", quantity: 3 }] },
  ])("does not send unverified shipment contents: %p", async ({ items }) => {
    const world = shipmentContainer({ orders: [shipmentOrder()], fulfillments: [{ ...fulfillment, items }] })
    await handleShipmentCreated(world.container, { id: "ful_01" }, config())
    expect(world.delivered).toHaveLength(0)
    expect(world.logs.some((log) => /shipment contents/.test(log.message))).toBe(true)
  })

  it.each([
    [],
    [{ details: { reference_id: "item_first", quantity: 2 } }],
    [{ details: { reference_id: "item_first", quantity: 2 } }, { details: { reference_id: "item_first", quantity: 2 } }],
    [{ details: { reference_id: "item_first", quantity: 0 } }, { details: { reference_id: "item_second", quantity: 1 } }],
    [{ details: { reference_id: "item_first", quantity: 3 } }, { details: { reference_id: "item_second", quantity: 1 } }],
    [{ details: { reference_id: "item_missing", quantity: 2 } }, { details: { reference_id: "item_second", quantity: 1 } }],
  ].map((recorded) => ({ recorded })))("does not guess quantities from inventory when recorded actions are invalid: %p", async ({ recorded }) => {
    const world = shipmentContainer({ orders: [shipmentOrder()], fulfillments: [fulfillment] }, recorded)
    expect(await handleShipmentCreated(world.container, { id: "ful_01" }, config())).toBe("failed")
    expect(world.delivered).toHaveLength(0)
    expect(world.logs.some((log) => /shipment contents/.test(log.message))).toBe(true)
  })

  it("reads recorded purchased units once per line for inventory kits", async () => {
    const order = shipmentOrder()
    order.items![0] = {
      ...order.items![0], quantity: null, detail: { quantity: 2 },
      variant: { inventory_items: [
        { inventory: { id: "inv_pool" }, required_quantity: 7 },
        { inventory: { id: "inv_packaging" }, required_quantity: 2 },
      ] },
    }
    const world = shipmentContainer({ orders: [order], fulfillments: [{
      ...fulfillment, items: [
        { line_item_id: "item_first", inventory_item_id: "inv_pool", quantity: 7 },
        { line_item_id: "item_first", inventory_item_id: "inv_packaging", quantity: 2 },
      ],
    }] }, [{ details: { reference_id: "item_first", quantity: 1 } }])
    await handleShipmentCreated(world.container, { id: "ful_01" }, config())
    expect(world.delivered).toHaveLength(1)
    expect(world.delivered[0].content.subject).toBe("Part of order #1042 has shipped")
    for (const body of [world.delivered[0].content.html, world.delivered[0].content.text]) {
      expect(body.match(/1 x First product/g)).toHaveLength(1)
      expect(body).not.toContain("7 x First product")
      expect(body).not.toContain("2 x First product")
      expect(body).not.toContain("Second product")
    }
  })

  it("renders the requested resend label and its URL, independently of label order", async () => {
    const labels = [
      { tracking_number: "OLD123", tracking_url: "https://carrier.example.com/OLD123" },
      { tracking_number: "NEW456", tracking_url: "https://carrier.example.com/NEW456" },
    ]
    for (const ordered of [labels, [...labels].reverse()]) {
      const world = shipmentContainer({ orders: [shipmentOrder()], fulfillments: [{ ...fulfillment, labels: ordered }] })
      await handleShipmentCreated(world.container, { id: "ful_01" }, config(), { idempotencySuffix: "NEW456" })
      expect(world.delivered).toHaveLength(1)
      for (const content of [world.delivered[0].content.html, world.delivered[0].content.text]) {
        expect(content).toContain("NEW456")
        expect(content).toContain("https://carrier.example.com/NEW456")
        expect(content).not.toContain("OLD123")
      }
      await handleShipmentCreated(world.container, { id: "ful_01" }, config(), { idempotencySuffix: "NEW456" })
      expect(world.delivered).toHaveLength(1)
    }
  })

  it("does not consume a resend key with another label when the requested number is absent", async () => {
    const world = shipmentContainer({ orders: [shipmentOrder()], fulfillments: [fulfillment] })
    expect(await handleShipmentCreated(world.container, { id: "ful_01" }, config(), { idempotencySuffix: "MISSING789" })).toBe("skipped")
    expect(world.delivered).toHaveLength(0)
  })

  it("reports whether the email went out: sent, skipped (no_notification, unknown fulfillment)", async () => {
    const world = shipmentContainer({ orders: [shipmentOrder()], fulfillments: [fulfillment] })
    expect(await handleShipmentCreated(world.container, { id: "ful_01" }, config())).toBe("sent")
    expect(await handleShipmentCreated(world.container, { id: "ful_01", no_notification: true }, config())).toBe("skipped")
    expect(await handleShipmentCreated(world.container, { id: "ful_missing" }, config())).toBe("skipped")
  })

  it("honours no_notification", async () => {
    const world = shipmentContainer({ orders: [shipmentOrder()], fulfillments: [fulfillment] })
    await handleShipmentCreated(world.container, { id: "ful_01", no_notification: true }, config())
    expect(world.delivered).toHaveLength(0)
  })
})

describe("staff action alerts", () => {
  it("emails every staff recipient once per payment session", async () => {
    const world = fakeContainer()
    const event = { kind: "paid_crypto_needs_action" as const, payment_session_id: "payses_1", cart_id: "cart_1", reason: "failed 5 times" }
    expect(await notifyStaffAction(world.container, event, config())).toBe(2)
    expect(await notifyStaffAction(world.container, event, config())).toBe(0)
    expect(world.delivered.map((d) => d.content.subject)).toEqual([
      "ACTION NEEDED: PAID CRYPTO ORDER NEEDS STAFF ACTION",
      "ACTION NEEDED: PAID CRYPTO ORDER NEEDS STAFF ACTION",
    ])
  })

  it("alerts an oversold order once per order and recipient, with the admin button, however often it is reported", async () => {
    const world = fakeContainer()
    const event = { kind: "order_pool_oversold" as const, payment_session_id: null, cart_id: "cart_9", order_id: "order_9", reason: "pool: Blue Dream" }
    expect(await notifyStaffAction(world.container, event, config())).toBe(2)
    expect(await notifyStaffAction(world.container, event, config())).toBe(0)
    expect(world.delivered).toHaveLength(2)
    expect(world.delivered[0].content.subject).toContain("A STOCK POOL THIS ORDER DRAWS ON IS BELOW ZERO")
    expect(world.delivered[0].content.text).toContain("order_9")
    expect(world.delivered[0].idempotency_key).toContain("order_9")
  })

  it("caps the 'paid cart not placed' alert at 10 an hour per recipient (anyone can provoke one); other kinds are never capped", async () => {
    const world = fakeContainer()
    const cfg = config({ staffRecipients: ["ops@example.test"] })
    for (let i = 0; i < 13; i++) {
      await notifyStaffAction(world.container, { kind: "paid_cart_stock_not_placed", payment_session_id: null, cart_id: `cart_${i}`, order_id: null, reason: "x" }, cfg)
    }
    expect(world.delivered.filter((d) => d.to === "ops@example.test")).toHaveLength(10)
    await notifyStaffAction(world.container, { kind: "order_pool_oversold", payment_session_id: null, cart_id: "c", order_id: "order_x", reason: "x" }, cfg)
    expect(world.delivered.filter((d) => d.to === "ops@example.test")).toHaveLength(11)
  })

  it("caps the 'paid cart holds an unavailable product' alert at 10 an hour per recipient, separately from 'not placed'", async () => {
    const world = fakeContainer()
    const cfg = config({ staffRecipients: ["ops@example.test", "two@example.test"] })
    for (let i = 0; i < 20; i++) {
      await notifyStaffAction(world.container, { kind: "paid_cart_unavailable_product", payment_session_id: null, cart_id: `cart_${i}`, order_id: null, reason: "x" }, cfg)
    }
    expect(world.delivered.filter((d) => d.to === "ops@example.test")).toHaveLength(10)
    expect(world.delivered.filter((d) => d.to === "two@example.test")).toHaveLength(10)
    await notifyStaffAction(world.container, { kind: "paid_cart_stock_not_placed", payment_session_id: null, cart_id: "cart_np", order_id: null, reason: "x" }, cfg)
    expect(world.delivered.filter((d) => d.to === "ops@example.test")).toHaveLength(11)
  })

  it("the hourly cap on 'paid cart not placed' does not count oversold-order alerts: ten of those never silence a real not-placed one", async () => {
    const world = fakeContainer()
    const cfg = config({ staffRecipients: ["ops@example.test"] })
    for (let i = 0; i < 12; i++) {
      await notifyStaffAction(world.container, { kind: "order_pool_oversold", payment_session_id: null, cart_id: null, order_id: `order_${i}`, reason: "x" }, cfg)
    }
    expect(world.delivered).toHaveLength(12)
    await notifyStaffAction(world.container, { kind: "paid_cart_stock_not_placed", payment_session_id: null, cart_id: "cart_real", order_id: null, reason: "x" }, cfg)
    expect(world.delivered).toHaveLength(13)
    expect(world.delivered[12].content.subject).toContain("PAID CART NOT PLACED")
  })

  it("alerts a paid cart that was not placed once per cart and recipient", async () => {
    const world = fakeContainer()
    const event = { kind: "paid_cart_stock_not_placed" as const, payment_session_id: null, cart_id: "cart_9", order_id: null, reason: "line over stock" }
    expect(await notifyStaffAction(world.container, event, config())).toBe(2)
    expect(await notifyStaffAction(world.container, event, config())).toBe(0)
    expect(world.delivered[0].content.subject).toContain("PAID CART NOT PLACED: A LINE IS OVER STOCK")
  })
})

describe("auth.password_reset", () => {
  const importedCustomer = {
    id: "cus_01",
    email: "buyer@example.test",
    first_name: "Sam",
    metadata: { legacy_user_id: "legacy_1" },
    loyalty_account: { id: "loyacc_01", legacy_user_id: "legacy_1", customer_id: "cus_01" },
  }
  const identity = (updatedMsAfterCreate: number) => ({
    entity_id: "buyer@example.test",
    created_at: "2026-10-01T00:00:00.000Z",
    updated_at: new Date(Date.parse("2026-10-01T00:00:00.000Z") + updatedMsAfterCreate).toISOString(),
    auth_identity_id: "authid_01",
    auth_identity: { id: "authid_01", app_metadata: { customer_id: "cus_01" } },
  })
  const event = { entity_id: "buyer@example.test", actor_type: "customer", token: "tok.en.value" }

  it("sends the claim email to an imported customer who never set a password", async () => {
    const world = fakeContainer({ customers: [importedCustomer], identities: [identity(100)] })
    await handlePasswordReset(world.container, event, config())

    expect(world.delivered).toHaveLength(1)
    const mail = world.delivered[0]
    expect(mail.template).toBe("claim-your-account")
    expect(mail.to).toBe("buyer@example.test")
    expect(mail.content.text).toContain(
      "https://shop.example.test/us/account/reset-password?token=tok.en.value&email=buyer%40example.test"
    )
    expect(mail.content.text).toMatch(/15 minutes/)
    expect(mail.content.text).toMatch(/once/)
    expect(mail.data).toEqual({ subject: "Claim your Rapid Fire account" })
    // the token is not part of the idempotency key or the stored row
    expect(JSON.stringify([mail.idempotency_key, mail.data])).not.toContain("tok.en.value")
  })

  it("records the invite on the auth identity, keeping customer_id (real providers only)", async () => {
    const world = fakeContainer({ customers: [importedCustomer], identities: [identity(100)] })
    await handlePasswordReset(world.container, event, config())
    expect(world.auth.updateAuthIdentities).toHaveBeenCalledTimes(1)
    const [[payload]] = world.auth.updateAuthIdentities.mock.calls as unknown as [[Array<{ id: string; app_metadata: any }>]]
    expect(payload[0].id).toBe("authid_01")
    expect(payload[0].app_metadata.customer_id).toBe("cus_01")
    expect(payload[0].app_metadata.claim_invite.count).toBe(1)

    const local = fakeContainer({ customers: [importedCustomer], identities: [identity(100)] })
    await handlePasswordReset(local.container, event, config({ provider: "local", production: false }))
    expect(local.auth.updateAuthIdentities).not.toHaveBeenCalled()
  })

  it("sends a plain reset email once the customer has set a password", async () => {
    const world = fakeContainer({ customers: [importedCustomer], identities: [identity(3 * 86_400_000)] })
    await handlePasswordReset(world.container, event, config())
    expect(world.delivered[0].template).toBe("password-reset")
    expect(world.auth.updateAuthIdentities).not.toHaveBeenCalled()
  })

  it("sends a plain reset email to an ordinary customer, and still sends when the customer row is missing", async () => {
    const native = fakeContainer({ customers: [{ id: "cus_02", email: "buyer@example.test", first_name: "Sam", metadata: null }], identities: [] })
    await handlePasswordReset(native.container, event, config())
    expect(native.delivered[0].template).toBe("password-reset")
    const none = fakeContainer()
    await handlePasswordReset(none.container, event, config())
    expect(none.delivered[0].template).toBe("password-reset")
  })

  it("does not trust a customer-editable claim: wording follows server-side facts only", async () => {
    // metadata.legacy_user_id set by the customer, but the auth identity belongs to someone else
    const mismatch = { ...identity(100), auth_identity: { id: "authid_09", app_metadata: { customer_id: "cus_other" } } }
    const world = fakeContainer({ customers: [importedCustomer], identities: [mismatch] })
    await handlePasswordReset(world.container, event, config())
    expect(world.delivered[0].template).toBe("password-reset")
  })

  it("M4: claim wording needs the loyalty account match, not metadata alone", async () => {
    const noLoyalty = fakeContainer({ customers: [{ ...importedCustomer, loyalty_account: null }], identities: [identity(100)] })
    await handlePasswordReset(noLoyalty.container, event, config())
    expect(noLoyalty.delivered[0].template).toBe("password-reset")

    const otherLegacyId = fakeContainer({
      customers: [{ ...importedCustomer, loyalty_account: { ...importedCustomer.loyalty_account, legacy_user_id: "legacy_2" } }],
      identities: [identity(100)],
    })
    await handlePasswordReset(otherLegacyId.container, event, config())
    expect(otherLegacyId.delivered[0].template).toBe("password-reset")

    const otherOwner = fakeContainer({
      customers: [{ ...importedCustomer, loyalty_account: { ...importedCustomer.loyalty_account, customer_id: "cus_other" } }],
      identities: [identity(100)],
    })
    await handlePasswordReset(otherOwner.container, event, config())
    expect(otherOwner.delivered[0].template).toBe("password-reset")
  })

  it("M4: caps the first name at 60 characters on one line", async () => {
    const world = fakeContainer({
      customers: [{ ...importedCustomer, first_name: "Sam\r\nBcc: x@evil.test " + "A".repeat(200) }],
      identities: [identity(100)],
    })
    await handlePasswordReset(world.container, event, config())
    const text = world.delivered[0].content.text
    const greeting = text.split("\n").find((line) => line.startsWith("Hi "))!
    expect(greeting).not.toContain("\r")
    expect(greeting.length).toBeLessThanOrEqual("Hi ,".length + 60)
    expect(text).not.toContain("A".repeat(61))
  })

  it("M4: sends at most 3 reset or claim emails per recipient per hour", async () => {
    const world = fakeContainer({ customers: [importedCustomer], identities: [identity(3 * 86_400_000)] })
    for (let i = 0; i < 5; i++) {
      await handlePasswordReset(world.container, { ...event, token: `token.${i}` }, config())
    }
    expect(world.delivered).toHaveLength(3)
    expect(world.logs.map((l) => l.message).join("\n")).toMatch(/throttled: password-reset not sent/)
    expect(world.logs.map((l) => l.message).join("\n")).not.toContain("buyer@example.test")
    // A different address is not affected.
    await handlePasswordReset(world.container, { ...event, entity_id: "other@example.test", token: "token.x" }, config())
    expect(world.delivered).toHaveLength(4)
  })

  it("is idempotent per token, but a new request (new token) sends again", async () => {
    const world = fakeContainer({ customers: [importedCustomer], identities: [identity(100)] })
    await handlePasswordReset(world.container, event, config())
    await handlePasswordReset(world.container, event, config())
    expect(world.delivered).toHaveLength(1)
    await handlePasswordReset(world.container, { ...event, token: "second.token" }, config())
    expect(world.delivered).toHaveLength(2)
  })

  const staffIdentity = {
    entity_id: "staff@example.test",
    created_at: "2026-10-01T00:00:00.000Z",
    updated_at: "2026-10-01T00:00:00.000Z",
    auth_identity_id: "authid_staff",
    auth_identity: { id: "authid_staff", app_metadata: { user_id: "user_01" } },
  }

  it("L4: sends no admin reset link unless the identity belongs to an admin user", async () => {
    const none = fakeContainer()
    await handlePasswordReset(none.container, { entity_id: "staff@example.test", actor_type: "user", token: "t.t.t" }, config())
    expect(none.delivered).toHaveLength(0)
    // A customer's identity with that address (app_metadata.customer_id only): still nothing.
    const customerOnly = fakeContainer({ identities: [identity(100)] })
    await handlePasswordReset(customerOnly.container, { entity_id: "buyer@example.test", actor_type: "user", token: "t.t.t" }, config())
    expect(customerOnly.delivered).toHaveLength(0)
  })

  it("links staff resets to the admin", async () => {
    const world = fakeContainer({ identities: [staffIdentity] })
    await handlePasswordReset(world.container, { entity_id: "staff@example.test", actor_type: "user", token: "t.t.t" }, config())
    expect(world.delivered[0].content.text).toContain("https://api.example.test/app/reset-password?token=t.t.t&email=staff%40example.test")
    expect(world.delivered[0].content.subject).toBe("Reset your Rapid Fire admin password")
  })

  it("ignores events it cannot use and never throws", async () => {
    const world = fakeContainer()
    await handlePasswordReset(world.container, { entity_id: "x@example.test", actor_type: "driver", token: "t" }, config())
    await handlePasswordReset(world.container, {}, config())
    expect(world.delivered).toHaveLength(0)
    world.query.graph.mockRejectedValue(new Error("db down"))
    await expect(handlePasswordReset(world.container, event, config())).resolves.toBeUndefined()
  })
})
