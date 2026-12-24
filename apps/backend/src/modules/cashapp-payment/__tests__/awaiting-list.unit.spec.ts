import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { listAwaitingCashApp } from "../lib/views"
import type { CashAppConfig } from "../lib/config"

// 1,100 open Cash App payments: more than the old 500-row read per query. The awaiting list must show all of them.
const openPayments = Array.from({ length: 1100 }, (_, i) => ({
  id: `pay_${i}`,
  provider_id: "pp_cashapp_default",
  amount: 10,
  currency_code: "usd",
  captured_at: null,
  canceled_at: null,
  created_at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(),
  data: { reference: `RF-${String(i).padStart(4, "0")}` },
  captures: [],
  payment_collection_id: `pc_${i}`,
  payment_session_id: null,
  payment_collection: {
    order: {
      id: `order_${i}`,
      display_id: i + 1,
      status: "pending",
      email: null,
      created_at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(),
      fulfillments: [],
    },
  },
}))

const graph = jest.fn(async (args: { filters?: { canceled_at?: unknown }; pagination?: { skip?: number; take?: number } }) => {
  const rows = args.filters?.canceled_at ? [] : openPayments
  const skip = args.pagination?.skip ?? 0
  const take = args.pagination?.take ?? rows.length
  return { data: rows.slice(skip, skip + take) }
})

const container = {
  resolve: (key: string) =>
    key === ContainerRegistrationKeys.QUERY ? { graph } : { listCashAppPayments: async () => [] },
} as never

const config = {
  cashtag: "rapidfire",
  autoCancelHours: 48,
  reportedGraceHours: 24,
  problems: [],
} as unknown as CashAppConfig

describe("listAwaitingCashApp", () => {
  it("returns every open Cash App payment, reading past the first 500", async () => {
    const payments = await listAwaitingCashApp(container, config, new Date("2026-02-01T00:00:00Z"))
    expect(payments).toHaveLength(1100)
    expect(new Set(payments.map((p) => p.payment_id)).size).toBe(1100)
  })

  it("reads the open payments in batches, never with one unbounded query", async () => {
    graph.mockClear()
    await listAwaitingCashApp(container, config, new Date("2026-02-01T00:00:00Z"))
    for (const [args] of graph.mock.calls) {
      expect((args as { pagination: { take: number } }).pagination.take).toBeLessThanOrEqual(500)
    }
  })
})
