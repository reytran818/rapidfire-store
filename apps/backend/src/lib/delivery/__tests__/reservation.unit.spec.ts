import { reselectDeliveryWindow } from "../reselection"
import { assertDeliveryWindow } from "../guard"
import { deletePaymentSessionsWorkflow } from "@medusajs/core-flows"

jest.mock("@medusajs/core-flows", () => ({
  deletePaymentSessionsWorkflow: jest.fn(),
}))
import DeliveryModuleService from "../../../modules/delivery/service"
import { deliverySettingsSchema } from "../windows"
import { createAgeVerification } from "../../age-verification"
import { runCheckoutGuards } from "../../checkout-validation"
import { DEFAULT_DEALS_FEES_SETTINGS } from "../../pricing-rules/settings"

const now = new Date("2026-03-09T15:00:00Z")
const start = "2026-03-09T16:00:00.000Z"
function fixture() {
  const holds: any[] = []
  const payments: any[] = []
  const notices: any[] = []
  const service = Object.create(DeliveryModuleService.prototype) as any
  let settings = deliverySettingsSchema.parse({
    enabled: true,
    areas: [{ name: "Test", zips: ["90001"] }],
    hours: { "1": { open: "09:00", close: "17:00" } },
    lead_minutes: 0,
    cutoff: "16:00",
    capacity: 1,
  })
  const locks = new Map<string, Promise<void>>()
  service.settings = jest.fn(async () => settings)
  service.installationTime = jest.fn(
    async () => new Date("2026-03-09T14:00:00Z"),
  )
  service.listDeliveryHolds = jest.fn(async (filter: any) =>
    holds.filter((h) => {
      if (filter.cart_id) return h.cart_id === filter.cart_id
      return (
        !h.released_at && h.start < filter.start.$lt && h.end > filter.end.$gt
      )
    }),
  )
  service.listDeliveryPayments = jest.fn(async (filter: any) =>
    payments.filter((p) =>
      filter.cart_id
        ? p.cart_id === filter.cart_id
        : p.collection_id === filter.collection_id,
    ),
  )
  service.createDeliveryHolds = jest.fn(async (row: any) => {
    await Promise.resolve()
    holds.push({ id: `hold_${holds.length}`, order_id: null, ...row })
    return holds[holds.length - 1]
  })
  service.updateDeliveryHolds = jest.fn(async (row: any) => {
    Object.assign(
      holds.find((h) => h.id === row.id),
      row,
    )
  })
  service.createDeliveryPayments = jest.fn(async (row: any) =>
    payments.push({ id: `payment_${payments.length}`, enabled: true, ...row }),
  )
  service.updateDeliveryPayments = jest.fn(async (row: any) =>
    Object.assign(
      payments.find((p) => p.id === row.id),
      row,
    ),
  )
  service.softDeleteDeliveryPayments = jest.fn(async (ids: string[]) => {
    const i = payments.findIndex((p) => ids.includes(p.id))
    if (i >= 0) payments.splice(i, 1)
  })
  service.createDeliveryNotices = jest.fn(async (row: any) => notices.push(row))
  const mutate = async (input: any) => {
    const releases: (() => void)[] = []
    const manager = {
      execute: async (sql: string, params: string[]) => {
        if (sql.includes("lock_shared")) return
        const key = params[0]
        const previous = locks.get(key) ?? Promise.resolve()
        const next = new Promise<void>((resolve) => releases.push(resolve))
        locks.set(
          key,
          previous.then(() => next),
        )
        await previous
      },
    }
    try {
      return await service.mutate_(
        { zip: "90001", now, ...input },
        { transactionManager: manager },
      )
    } finally {
      releases.reverse().forEach((release) => release())
    }
  }
  return {
    service,
    holds,
    payments,
    notices,
    mutate,
    settings: (value: typeof settings) => {
      settings = value
    },
    getSettings: () => settings,
  }
}
describe("delivery reservation transactions", () => {
  const savedSecret = process.env.AGE_VERIFICATION_SECRET
  beforeAll(() => {
    process.env.AGE_VERIFICATION_SECRET = "delivery-card-completion-test-secret"
  })
  afterAll(() => {
    if (savedSecret === undefined) delete process.env.AGE_VERIFICATION_SECRET
    else process.env.AGE_VERIFICATION_SECRET = savedSecret
  })

  it("keeps a card's bound window at checkout completion after closure, while refusing a new payment", async () => {
    const f = fixture()
    await f.mutate({ action: "reserve", cart_id: "cart_a", start })
    await f.mutate({ action: "bind", cart_id: "cart_a", collection_id: "paycol_a" })
    const cart = {
      id: "cart_a",
      metadata: { age_verification: createAgeVerification("cart_a", new Date()) },
      shipping_address: { postal_code: "90001" },
      payment_collection: {
        id: "paycol_a",
        payment_sessions: [{ provider_id: "pp_octopay_native", status: "pending", created_at: "2026-03-09T15:00:00Z" }],
      },
    }
    const services: Record<string, unknown> = {
      delivery: { mutate: f.mutate },
      query: { graph: async () => ({ data: [cart] }) },
      deals: { getSettings: async () => DEFAULT_DEALS_FEES_SETTINGS },
      logger: { warn: () => undefined },
    }
    const container = { resolve: (key: string) => services[key] } as never
    // Review succeeds, then the gateway authorizes while its native session stays pending.
    await assertDeliveryWindow(container, "cart_a", true)
    f.settings({ ...f.getSettings(), closed_dates: ["2026-03-09"] })
    await expect(runCheckoutGuards(cart, container)).resolves.toBeUndefined()
    expect(f.holds[0]).toMatchObject({ start, needs_attention: true })
    expect(f.payments).toHaveLength(1)
    expect(f.payments[0].start).toBe(start)
    await expect(assertDeliveryWindow(container, "cart_a", true)).rejects.toThrow()
    // A stale card session behind the actual selected provider gives no exemption.
    cart.payment_collection.payment_sessions.unshift({ provider_id: "pp_cashapp_default", status: "pending", created_at: "2026-03-09T15:00:00Z" })
    await expect(assertDeliveryWindow(container, "cart_a", false, { phase: "completion" })).rejects.toThrow()
  })

  it("still refuses card completion without a recorded delivery binding", async () => {
    const f = fixture()
    const services = {
      delivery: { mutate: f.mutate },
      query: { graph: async () => ({ data: [{
        id: "cart_a",
        shipping_address: { postal_code: "90001" },
        payment_collection: { id: "paycol_a", payment_sessions: [{ provider_id: "pp_octopay_native", status: "pending", created_at: "2026-03-09T15:00:00Z" }] },
      }] }) },
    }
    await expect(assertDeliveryWindow({ resolve: (key) => services[key] }, "cart_a", false, { phase: "completion" }))
      .rejects.toThrow("recorded before payment")
    expect(f.payments).toHaveLength(0)
  })

  it.each([
    ["2026-03-09T13:59:59Z", true],
    ["2026-03-09T14:00:00Z", false],
    [null, false],
  ])("grandfathers card completion only with a trusted pre-installation attempt: %s", async (created_at, eligible) => {
    const f = fixture()
    const services = {
      delivery: { mutate: f.mutate },
      query: { graph: async () => ({ data: [{
        id: "cart_a",
        metadata: { payment_started_at: "1990-01-01" },
        shipping_address: { postal_code: "90001" },
        payment_collection: { id: "paycol_a", payment_sessions: [{ provider_id: "pp_octopay_native", status: "pending", created_at }] },
      }] }) },
    }
    const completion = assertDeliveryWindow({ resolve: (key) => services[key] }, "cart_a", false, { phase: "completion" })
    if (eligible) {
      await expect(completion).resolves.toBeUndefined()
      expect(f.payments[0]).toMatchObject({ enabled: false, needs_attention: true })
    } else {
      await expect(completion).rejects.toThrow("recorded before payment")
      expect(f.payments).toHaveLength(0)
    }
  })

  it.each(["authorized", "crypto"])("preserves pre-feature timestamp selection for an already committed %s session", async (state) => {
    const f = fixture()
    const committed = {
      provider_id: state === "crypto" ? "pp_crypto_default" : "pp_octopay_native",
      status: state === "crypto" ? "pending" : "authorized",
      created_at: "2026-03-09T13:59:59Z",
      data: state === "crypto" ? { pending_tx: "hash" } : {},
    }
    const services = {
      delivery: { mutate: f.mutate },
      query: { graph: async () => ({ data: [{
        id: "cart_a",
        shipping_address: { postal_code: "90001" },
        payment_collection: { id: "paycol_a", payment_sessions: [
          committed,
          { provider_id: "pp_cashapp_default", status: "pending", created_at: "2026-03-09T15:00:00Z" },
        ] },
      }] }) },
    }
    await expect(assertDeliveryWindow({ resolve: (key) => services[key] }, "cart_a", false, { phase: "completion" }))
      .resolves.toBeUndefined()
    expect(f.payments[0]).toMatchObject({ enabled: false, needs_attention: true })
  })

  it("serializes two carts competing for the final place", async () => {
    const f = fixture()
    const result = await Promise.allSettled(
      ["cart_a", "cart_b"].map((cart_id) =>
        f.mutate({ action: "reserve", cart_id, start }),
      ),
    )
    expect(result.filter((r) => r.status === "fulfilled")).toHaveLength(1)
    expect(f.holds).toHaveLength(1)
    expect(
      (result.find((r) => r.status === "rejected") as PromiseRejectedResult)
        .reason.message,
    ).toMatch(/full/)
  })
  it("frees released and expired holds and preserves the old hold when a move is full", async () => {
    const f = fixture()
    await f.mutate({ action: "reserve", cart_id: "cart_a", start })
    await f.mutate({ action: "release", cart_id: "cart_a" })
    await f.mutate({ action: "reserve", cart_id: "cart_b", start })
    await f.mutate({
      action: "reserve",
      cart_id: "cart_a",
      start: "2026-03-09T17:00:00.000Z",
    })
    await expect(
      f.mutate({ action: "reserve", cart_id: "cart_a", start }),
    ).rejects.toThrow(/full/)
    expect(f.holds.find((h) => h.cart_id === "cart_a").start).toContain("T17:")
    await f.mutate({
      action: "reserve",
      cart_id: "cart_c",
      start,
      now: new Date("2026-03-09T15:16:00Z"),
    })
    expect(f.holds.find((h) => h.cart_id === "cart_c")).toBeDefined()
  })
  it("honors an off-switch payment snapshot after staff enable windows", async () => {
    const f = fixture()
    const configured = f.getSettings()
    f.settings({ ...configured, enabled: false })
    await f.mutate({
      action: "bind",
      cart_id: "cart_off",
      collection_id: "paycol_off",
    })
    f.settings(configured)
    await expect(
      f.mutate({
        action: "validate",
        cart_id: "cart_off",
        collection_id: "paycol_off",
        money_moved: true,
      }),
    ).resolves.toBeNull()
  })
  it("binds payment before money moves and refuses shopper mutation afterwards", async () => {
    const f = fixture()
    await f.mutate({ action: "reserve", cart_id: "cart_a", start })
    await f.mutate({
      action: "bind",
      cart_id: "cart_a",
      collection_id: "paycol_a",
    })
    await expect(
      f.mutate({
        action: "reserve",
        cart_id: "cart_a",
        start: "2026-03-09T17:00:00.000Z",
      }),
    ).rejects.toThrow(/Payment has started/)
    await expect(
      f.mutate({ action: "release", cart_id: "cart_a" }),
    ).rejects.toThrow(/Payment has started/)
    expect(f.payments[0].start).toBe(start)
  })
  it("keeps the paid snapshot after expiry and closure and flags staff", async () => {
    const f = fixture()
    await f.mutate({ action: "reserve", cart_id: "cart_a", start })
    await f.mutate({
      action: "bind",
      cart_id: "cart_a",
      collection_id: "paycol_a",
    })
    f.settings({ ...f.getSettings(), closed_dates: ["2026-03-09"] })
    const hold = await f.mutate({
      action: "validate",
      cart_id: "cart_a",
      collection_id: "paycol_a",
      money_moved: true,
      now: new Date("2026-03-09T18:00:00Z"),
    })
    expect(hold.start).toBe(start)
    expect(hold.needs_attention).toBe(true)
    expect(hold.expires_at).toEqual(new Date("2026-03-09T18:15:00Z"))
  })
  it("refuses another cart's payment snapshot", async () => {
    const f = fixture()
    await f.mutate({ action: "reserve", cart_id: "cart_a", start })
    await f.mutate({
      action: "bind",
      cart_id: "cart_a",
      collection_id: "paycol_a",
    })
    await expect(
      f.mutate({
        action: "validate",
        cart_id: "cart_b",
        collection_id: "paycol_a",
        money_moved: true,
      }),
    ).rejects.toThrow(/recorded/)
  })
  it("writes one window-change notice and consumes capacity for the order", async () => {
    const f = fixture()
    await f.mutate({ action: "reserve", cart_id: "cart_a", start })
    await f.mutate({ action: "commit", cart_id: "cart_a", order_id: "order_a" })
    await f.mutate({
      action: "move",
      cart_id: "cart_a",
      order_id: "order_a",
      start: "2026-03-09T17:00:00.000Z",
    })
    expect(f.notices).toHaveLength(1)
    await expect(
      f.mutate({
        action: "reserve",
        cart_id: "cart_b",
        start: "2026-03-09T17:00:00.000Z",
        now: new Date("2026-03-09T15:30:00Z"),
      }),
    ).rejects.toThrow(/full/)
    await f.mutate({ action: "cancel", cart_id: "cart_a" })
    await expect(
      f.mutate({
        action: "reserve",
        cart_id: "cart_b",
        start: "2026-03-09T17:00:00.000Z",
      }),
    ).resolves.toBeTruthy()
  })
})

it("expires a retry hold until an order consumes its capacity", async () => {
  const f = fixture()
  await f.mutate({ action: "reserve", cart_id: "cart_a", start })
  await f.mutate({
    action: "bind",
    cart_id: "cart_a",
    collection_id: "paycol_a",
  })
  await f.mutate({
    action: "validate",
    cart_id: "cart_a",
    collection_id: "paycol_a",
    money_moved: true,
    now: new Date("2026-03-09T15:05:00Z"),
  })
  expect(
    await f.service.occupancy(
      start,
      "2026-03-09T17:00:00.000Z",
      new Date("2026-03-09T15:21:00Z"),
    ),
  ).toBe(0)
  await f.mutate({ action: "commit", cart_id: "cart_a", order_id: "order_a" })
  expect(
    await f.service.occupancy(
      start,
      "2026-03-09T17:00:00.000Z",
      new Date("2026-03-09T15:21:00Z"),
    ),
  ).toBe(1)
})

it("flags a selected window when honoring an earlier off-switch payment", async () => {
  const f = fixture()
  const configured = f.getSettings()
  f.settings({ ...configured, enabled: false })
  await f.mutate({
    action: "bind",
    cart_id: "cart_a",
    collection_id: "paycol_a",
  })
  f.settings(configured)
  await f.mutate({ action: "reserve", cart_id: "cart_a", start })
  const hold = await f.mutate({
    action: "validate",
    cart_id: "cart_a",
    collection_id: "paycol_a",
    money_moved: true,
  })
  expect(hold.start).toBe(start)
  expect(hold.needs_attention).toBe(true)
})

it.each(["reserve", "release"])(
  "resets a failed attempt before %s, preserving paid bindings",
  async (action) => {
    const f = fixture()
    await f.mutate({ action: "reserve", cart_id: "cart_a", start })
    await f.mutate({
      action: "bind",
      cart_id: "cart_a",
      collection_id: "paycol_a",
    })
    await expect(
      f.mutate({ action: "reset", cart_id: "cart_a" }),
    ).rejects.toThrow(/retired/)
    await expect(
      f.mutate({
        action: "reset",
        cart_id: "cart_a",
        attempts_retired: true,
        money_moved: true,
      }),
    ).rejects.toThrow(/Payment/)
    expect(f.payments).toHaveLength(1)
    await f.mutate({
      action: "reset",
      cart_id: "cart_a",
      attempts_retired: true,
    })
    expect(f.payments).toHaveLength(0)
    expect(f.service.softDeleteDeliveryPayments).toHaveBeenCalled()
    const hold = await f.mutate({
      action,
      cart_id: "cart_a",
      start: "2026-03-09T17:00:00.000Z",
    })
    if (action === "reserve") expect(hold.start).toContain("T17:")
    else expect(hold.released_at).toBeTruthy()
  },
)

it.each(["authorized", "captured", "submitted-crypto"])(
  "grandfathers a pre-feature %s attempt without a snapshot and durably flags staff",
  async () => {
    const f = fixture()
    const input = {
      action: "validate",
      cart_id: "cart_old",
      collection_id: "paycol_old",
      money_moved: true,
      payment_started_at: "2026-03-09T13:59:59Z",
    }
    await expect(f.mutate(input)).resolves.toBeNull()
    expect(f.payments).toEqual([
      expect.objectContaining({
        cart_id: "cart_old",
        enabled: false,
        needs_attention: true,
      }),
    ])
    await expect(f.mutate(input)).resolves.toBeNull()
    expect(f.payments).toHaveLength(1)
  },
)

it.each([undefined, "invalid", "2026-03-09T14:00:00Z", "2026-03-09T14:00:01Z"])(
  "refuses an unbound attempt without a trusted pre-feature timestamp: %s",
  async (payment_started_at) => {
    const f = fixture()
    await expect(
      f.mutate({
        action: "validate",
        cart_id: "cart_new",
        collection_id: "paycol_new",
        money_moved: true,
        payment_started_at,
      }),
    ).rejects.toThrow(/recorded/)
    expect(f.payments).toHaveLength(0)
  },
)

it("never grandfathers a foreign collection binding even with an old timestamp", async () => {
  const f = fixture()
  await f.mutate({ action: "reserve", cart_id: "cart_a", start })
  await f.mutate({
    action: "bind",
    cart_id: "cart_a",
    collection_id: "paycol_a",
  })
  await expect(
    f.mutate({
      action: "validate",
      cart_id: "cart_b",
      collection_id: "paycol_a",
      money_moved: true,
      payment_started_at: "2026-03-09T13:00:00Z",
    }),
  ).rejects.toThrow(/another cart|recorded/)
  await expect(
    f.mutate({
      action: "validate",
      cart_id: "cart_a",
      collection_id: "paycol_other",
      money_moved: true,
      payment_started_at: "2026-03-09T13:00:00Z",
    }),
  ).rejects.toThrow(/collection/)
})

it.each([false, true])(
  "adopts the server cart's newly created collection from a provisional binding, money moved: %s",
  async (money_moved) => {
    const f = fixture()
    await f.mutate({ action: "reserve", cart_id: "cart_a", start })
    await f.mutate({
      action: "bind",
      cart_id: "cart_a",
      collection_id: "cart:cart_a",
    })
    await expect(
      f.mutate({
        action: "validate",
        cart_id: "cart_a",
        collection_id: "paycol_a",
        money_moved,
      }),
    ).resolves.toBeTruthy()
    expect(f.payments[0].collection_id).toBe("paycol_a")
    expect(f.payments[0].start).toBe(start)
  },
)

it("never adopts another cart's real collection through a provisional binding", async () => {
  const f = fixture()
  await f.mutate({ action: "reserve", cart_id: "cart_a", start })
  await f.mutate({
    action: "bind",
    cart_id: "cart_a",
    collection_id: "cart:cart_a",
  })
  await f.mutate({
    action: "reserve",
    cart_id: "cart_b",
    start: "2026-03-09T17:00:00.000Z",
  })
  await f.mutate({
    action: "bind",
    cart_id: "cart_b",
    collection_id: "paycol_b",
  })
  await expect(
    f.mutate({
      action: "validate",
      cart_id: "cart_a",
      collection_id: "paycol_b",
      money_moved: true,
    }),
  ).rejects.toThrow(/another cart/)
  expect(f.payments.find((p) => p.cart_id === "cart_a").collection_id).toBe(
    "cart:cart_a",
  )
})

it.each(["available", "closed", "full", "changed-zip"])(
  "revalidates an expired unchanged promise before requoting: %s",
  async (state) => {
    const f = fixture()
    await f.mutate({ action: "reserve", cart_id: "cart_a", start })
    await f.mutate({
      action: "bind",
      cart_id: "cart_a",
      collection_id: "paycol_a",
    })
    if (state === "closed")
      f.settings({ ...f.getSettings(), closed_dates: ["2026-03-09"] })
    if (state === "full")
      await f.mutate({
        action: "reserve",
        cart_id: "cart_b",
        start,
        now: new Date("2026-03-09T15:16:00Z"),
      })
    const job = f.mutate({
      action: "bind",
      cart_id: "cart_a",
      collection_id: "paycol_a",
      zip: state === "changed-zip" ? "90002" : "90001",
      now: new Date("2026-03-09T15:17:00Z"),
    })
    if (state === "available") {
      await expect(job).resolves.toMatchObject({
        start,
        expires_at: new Date("2026-03-09T15:32:00Z"),
      })
      expect(f.payments).toHaveLength(1)
    } else await expect(job).rejects.toThrow()
  },
)

it("recovers a normal pending crypto quote after expiry and a closed-window requote refusal", async () => {
  const f = fixture()
  await f.mutate({ action: "reserve", cart_id: "cart_a", start })
  await f.mutate({
    action: "bind",
    cart_id: "cart_a",
    collection_id: "paycol_a",
  })
  const time = new Date("2026-03-09T15:30:00Z")
  const clock = jest.spyOn(Date, "now").mockReturnValue(time.getTime())
  let sessions: any[] = [
    {
      id: "ps_a",
      provider_id: "pp_crypto_default",
      status: "pending",
      data: {
        chain: "ethereum",
        quoted_at: "2026-03-09T15:00:00Z",
        not_after: "2026-03-09T15:25:00Z",
      },
    },
  ]
  f.service.mutate = (input) => f.mutate({ ...input, now: time })
  // Removing the recorded hour invalidates A while leaving B open.
  f.settings({
    ...f.getSettings(),
    hours: { "1": { open: "10:00", close: "17:00" } },
  })
  const services = {
    cryptoLedger: { listCryptoSessionStates: async () => [] },
    delivery: f.service,
    locking: { execute: async (_key, job) => job() },
    query: {
      graph: async () => ({
        data: [
          {
            id: "cart_a",
            shipping_address: { postal_code: "90001" },
            payment_collection: { id: "paycol_a", payment_sessions: sessions },
          },
        ],
      }),
    },
  }
  const container = { resolve: (key) => services[key] } as any
  const retire = deletePaymentSessionsWorkflow as unknown as jest.Mock
  retire.mockReturnValue({
    run: async () => {
      sessions = []
    },
  })
  try {
    await expect(
      assertDeliveryWindow(container, "cart_a", true),
    ).rejects.toThrow(/no longer available/)
    expect(f.payments[0].start).toBe(start)
    const next = "2026-03-09T17:00:00.000Z"
    await reselectDeliveryWindow(container, {
      action: "reserve",
      cart_id: "cart_a",
      start: next,
    })
    await assertDeliveryWindow(container, "cart_a", true)
    expect(retire).toHaveBeenCalled()
    expect(f.payments).toHaveLength(1)
    expect(f.payments[0].start).toBe(next)
    expect(f.holds[0].start).toBe(next)
  } finally {
    clock.mockRestore()
  }
})

it("directs an unpaid pre-feature payment binding to a new cart", async () => {
  const f = fixture()
  const configured = f.getSettings()
  f.settings({ ...configured, enabled: false })
  await f.mutate({ action: "bind", cart_id: "cart_a", collection_id: "paycol_a" })
  f.settings(configured)
  await expect(f.mutate({ action: "validate", cart_id: "cart_a", collection_id: "paycol_a", money_moved: false })).rejects.toMatchObject({
    message: "Payment started before delivery windows were enabled. Contact the store or start a new cart.",
    code: "shopper_refusal",
  })
})
