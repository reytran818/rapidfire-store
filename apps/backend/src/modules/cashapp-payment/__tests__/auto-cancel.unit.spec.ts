// Cancellation is injected below. Keep the workflow engine out of this job unit suite.
jest.mock("../workflows/cancel-unpaid-cashapp-order", () => ({
  cancelUnpaidCashAppOrderWorkflow: jest.fn(() => {
    throw new Error("Inject the cancellation dependency in job unit tests")
  }),
}))

import { cashAppPaymentLockKey, runCashAppAutoCancel } from "../lib/auto-cancel"
import type { LoadedCashApp } from "../lib/load"
import { toLoadedOrder } from "../lib/load"

// Invented data only.
const H = 3_600_000
const NOW = new Date("2026-10-11T12:00:00Z")
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * H).toISOString()

function loaded(id: string, extra: { payment?: Partial<LoadedCashApp["payment"]>; order?: Partial<NonNullable<LoadedCashApp["order"]>> | null; record?: LoadedCashApp["record"] } = {}): LoadedCashApp {
  return {
    payment: {
      id,
      provider_id: "pp_cashapp_default",
      amount_cents: 5699,
      currency_code: "usd",
      captured_at: null,
      canceled_at: null,
      payment_collection_id: `pc_${id}`,
      payment_session_id: `ps_${id}`,
      reference: `RF-${id.toUpperCase().slice(-4)}`,
      captured_by: null,
      capture_count: 0,
      ...extra.payment,
    },
    order:
      extra.order === null
        ? null
        : {
            id: `order_${id}`,
            display_id: 1,
            status: "pending",
            email: null,
            created_at: hoursAgo(60),
            active_fulfillments: 0,
            ...extra.order,
          },
    record: extra.record ?? null,
  }
}

function harness(states: Record<string, LoadedCashApp[]>, options: { open?: string[]; canceled?: string[] } = {}) {
  // Each load returns the next state for that payment (the last one repeats).
  const reads: Record<string, number> = {}
  const events: string[] = []
  const logs = { info: [] as string[], warn: [] as string[], error: [] as string[] }
  const deps = {
    load: jest.fn(async (id: string) => {
      const list = states[id]
      const i = Math.min(reads[id] ?? 0, list.length - 1)
      reads[id] = (reads[id] ?? 0) + 1
      events.push(`load:${id}`)
      return list[i]
    }),
    cancel: jest.fn(async (id: string) => {
      events.push(`cancel:${id}`)
    }),
    withLock: (async <T>(id: string, fn: () => Promise<T>): Promise<T> => {
      events.push(`lock:${cashAppPaymentLockKey(id)}`)
      const result = await fn()
      events.push(`unlock:${id}`)
      return result
    }) as <T>(id: string, fn: () => Promise<T>) => Promise<T>,
    listOpen: async () => options.open ?? Object.keys(states),
    listCanceled: async () => options.canceled ?? [],
    logger: {
      info: (m: string) => logs.info.push(m),
      warn: (m: string) => logs.warn.push(m),
      error: (m: string) => logs.error.push(m),
    },
  }
  const run = (dryRun = false) => runCashAppAutoCancel({} as never, { now: NOW, dryRun, deps })
  return { deps, events, logs, run }
}

describe("M1: auto-cancel takes the payment lock and re-checks inside it", () => {
  it("cancels an overdue unpaid order inside the cashapp-payment:<id> lock", async () => {
    const t = harness({ pay_1: [loaded("pay_1")] })
    const summary = await t.run()
    expect(t.events).toEqual(["load:pay_1", "lock:cashapp-payment:pay_1", "load:pay_1", "cancel:pay_1", "unlock:pay_1"])
    expect(summary.canceled).toEqual([expect.objectContaining({ order_id: "order_pay_1", reason: "unpaid" })])
  })

  it("does not cancel when staff captured while the job waited for the lock", async () => {
    const t = harness({
      pay_1: [loaded("pay_1"), loaded("pay_1", { payment: { captured_at: NOW.toISOString(), capture_count: 1 } })],
    })
    const summary = await t.run()
    expect(t.deps.cancel).not.toHaveBeenCalled()
    expect(summary.canceled).toEqual([])
  })

  it("never cancels a partially captured payment: logs NEEDS STAFF ACTION", async () => {
    const t = harness({
      pay_1: [loaded("pay_1"), loaded("pay_1", { payment: { capture_count: 1 } })],
    })
    const summary = await t.run()
    expect(t.deps.cancel).not.toHaveBeenCalled()
    expect(summary.needs_staff).toEqual([expect.objectContaining({ order_id: "order_pay_1", reason: "has_capture" })])
    expect(t.logs.warn.join("\n")).toMatch(/UNPAID CASH APP ORDER NEEDS STAFF ACTION: order order_pay_1 .*capture row/)
  })

  it("does not take the lock for orders that are not due", async () => {
    const t = harness({ pay_1: [loaded("pay_1", { order: { created_at: hoursAgo(1) } })] })
    const summary = await t.run()
    expect(t.events.some((e) => e.startsWith("lock:"))).toBe(false)
    expect(summary.waiting).toBe(1)
  })

  it("dry run decides inside the lock but changes nothing", async () => {
    const t = harness({ pay_1: [loaded("pay_1")] })
    const summary = await t.run(true)
    expect(t.deps.cancel).not.toHaveBeenCalled()
    expect(summary.canceled).toHaveLength(1)
  })

  it("a report only extends the deadline when it was allowed to", async () => {
    const reported = (denied: boolean) =>
      loaded("pay_1", {
        record: { customer_reported_at: hoursAgo(10), report_grace_denied: denied } as never,
      })
    const allowed = harness({ pay_1: [reported(false)] })
    expect((await allowed.run()).waiting_reported).toHaveLength(1)
    const denied = harness({ pay_1: [reported(true)] })
    expect((await denied.run()).canceled).toHaveLength(1)
  })
})

describe("M2: open orders whose Cash App payment is already canceled", () => {
  it("are canceled at once (stock released) and logged", async () => {
    const canceled = loaded("pay_9", {
      payment: { canceled_at: hoursAgo(0.5) },
      order: { created_at: hoursAgo(0.4) },
    })
    const t = harness({ pay_9: [canceled] }, { open: [], canceled: ["pay_9"] })
    const summary = await t.run()
    expect(t.deps.cancel).toHaveBeenCalledWith("pay_9", expect.stringMatching(/already canceled/))
    expect(summary.canceled).toEqual([expect.objectContaining({ order_id: "order_pay_9", reason: "payment_canceled" })])
    expect(t.logs.info.join("\n")).toMatch(/its Cash App payment pay_9 was already canceled; stock reservations released/)
  })

  it("leave canceled orders and payments with a capture alone", async () => {
    const t = harness(
      {
        pay_a: [loaded("pay_a", { payment: { canceled_at: hoursAgo(1) }, order: { status: "canceled" } })],
        pay_b: [loaded("pay_b", { payment: { canceled_at: hoursAgo(1), capture_count: 1 } })],
      },
      { open: [], canceled: ["pay_a", "pay_b"] }
    )
    const summary = await t.run()
    expect(t.deps.cancel).not.toHaveBeenCalled()
    expect(summary.needs_staff.map((n) => n.reason)).toEqual(["has_capture"])
  })
})

describe.each(["canceled", "overdue"])("mixed-provider cancellation safety for %s Cash App", (cashAppState) => {
  const otherPayment = (provider: string, state: Record<string, unknown>) =>
    toLoadedOrder({
      id: "order_pay_1",
      status: "pending",
      created_at: hoursAgo(60),
      payment_collections: [{ id: "pc_other", payments: [{
        id: "pay_other", provider_id: provider, amount: 56.99, currency_code: "usd", ...state,
      }] }],
    })

  it.each<[string, string, Record<string, unknown>]>([
    ["captured card", "pp_card_default", { captured_at: hoursAgo(1), captures: [{ id: "cap_1" }] }],
    ["partial card capture", "pp_card_default", { captures: [{ id: "cap_1" }] }],
    ["canceled payment with a capture", "pp_card_default", { canceled_at: hoursAgo(1), captures: [{ id: "cap_1" }] }],
    ["another captured Cash App", "pp_cashapp_default", { captures: [{ id: "cap_1" }] }],
    ["authorized card", "pp_card_default", {}],
    ["authorized crypto", "pp_crypto_default", {}],
  ])("reports Cash App with %s for staff without canceling the order", async (_label, provider, state) => {
    const row = loaded("pay_1", {
      payment: { canceled_at: cashAppState === "canceled" ? hoursAgo(1) : null },
      order: otherPayment(provider, state),
    })
    const t = harness({ pay_1: [row] }, {
      open: cashAppState === "overdue" ? ["pay_1"] : [],
      canceled: cashAppState === "canceled" ? ["pay_1"] : [],
    })
    const summary = await t.run()
    expect(t.deps.cancel).not.toHaveBeenCalled()
    expect(summary.canceled).toEqual([])
    expect(summary.needs_staff).toHaveLength(1)
    expect(t.logs.warn.join("\n")).toContain("UNPAID CASH APP ORDER NEEDS STAFF ACTION")
  })

  it("rechecks other-provider captures after acquiring the payment lock", async () => {
    const payment = { canceled_at: cashAppState === "canceled" ? hoursAgo(1) : null }
    const t = harness({ pay_1: [loaded("pay_1", { payment }), loaded("pay_1", {
      payment,
      order: otherPayment("pp_card_default", { captures: [{ id: "cap_1" }] }),
    })] })
    const summary = await t.run()
    expect(t.events).toContain("lock:cashapp-payment:pay_1")
    expect(t.deps.cancel).not.toHaveBeenCalled()
    expect(summary.needs_staff).toHaveLength(1)
  })

  it("still cancels unpaid Cash App when another provider was canceled without captures", async () => {
    const t = harness({ pay_1: [loaded("pay_1", {
      payment: { canceled_at: cashAppState === "canceled" ? hoursAgo(1) : null },
      order: otherPayment("pp_card_default", { canceled_at: hoursAgo(1) }),
    })] })
    expect((await t.run()).canceled).toHaveLength(1)
  })
})
