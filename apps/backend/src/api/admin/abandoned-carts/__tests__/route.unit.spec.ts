import { reconcileRecoveries } from "../../../../lib/lifecycle/abandoned-runner"
import { GET } from "../route"
import { lifecycleService } from "../../../../lib/email/preferences"

jest.mock("../../../../lib/email/preferences", () => ({ lifecycleService: jest.fn() }))
jest.mock("../../../../lib/inventory/settle", () => ({ dbOf: jest.fn(() => ({})) }))
jest.mock("../../../../lib/lifecycle/stats", () => ({ loadAbandonedSummary: jest.fn(async () => ({ reminded: 1200 })) }))
jest.mock("../../../../lib/lifecycle/abandoned-runner", () => ({ reconcileRecoveries: jest.fn(async () => undefined) }))

// 1,200 reminded carts, newest first: more than the old 1,000-row read and the old 100-row screen cap.
const carts = Array.from({ length: 1200 }, (_, i) => ({
  id: `aband_${i}`,
  cart_id: `cart_${i}`,
  email: `shopper${i}@example.com`,
  item_count: 1,
  value_cents: 1000,
  currency_code: "usd",
  status: "sent",
  stop_reason: null,
  reminders_sent: 1,
  send_failures: 0,
  first_reminder_at: null,
  last_reminder_at: null,
  recovered_at: null,
  recovered_order_id: null,
  recovered_value_cents: null,
  created_at: new Date(Date.UTC(2026, 0, 1) - i * 1000).toISOString(),
}))

const listAbandonedCarts = jest.fn(async (_filters: unknown, config: { skip?: number; take?: number }) =>
  carts.slice(config.skip ?? 0, (config.skip ?? 0) + (config.take ?? carts.length))
)

const listAndCountAbandonedCarts = jest.fn(async (filters: unknown, config: { skip?: number; take?: number }) => [
  await listAbandonedCarts(filters, config),
  carts.length,
])

const response = () => ({ json: jest.fn(), setHeader: jest.fn() })

describe("GET /admin/abandoned-carts", () => {
  beforeEach(() => {
    listAbandonedCarts.mockClear()
    ;(lifecycleService as jest.Mock).mockReturnValue({ listAbandonedCarts, listAndCountAbandonedCarts, getSettings: async () => ({ recovery_reconcile_failed: true, recovery_checked_at: null }) })
  })

  it("returns the count of every reminded cart and the requested page", async () => {
    const res = response()
    await GET({ query: { limit: "25", offset: "50" }, scope: {} } as never, res as never)
    const body = res.json.mock.calls[0][0]
    expect(body.count).toBe(1200)
    expect(body.limit).toBe(25)
    expect(body.offset).toBe(50)
    expect(body.carts).toHaveLength(25)
    expect(body.carts[0].cart_id).toBe("cart_50")
  })

  it("takes the stats from the SQL aggregate over every row, not from the page", async () => {
    const res = response()
    await GET({ query: {}, scope: {} } as never, res as never)
    expect(res.json.mock.calls[0][0].stats.reminded).toBe(1200)
  })

  it("caps the page size at 200", async () => {
    const res = response()
    await GET({ query: { limit: "999" }, scope: {} } as never, res as never)
    expect(res.json.mock.calls[0][0].carts).toHaveLength(200)
  })

  it("masks addresses", async () => {
    const res = response()
    await GET({ query: { limit: "1" }, scope: {} } as never, res as never)
    expect(JSON.stringify(res.json.mock.calls[0][0])).not.toContain("shopper0@example.com")
  })
})

it("never reconciles on GET and exposes the last scheduled failure", async () => {
  jest.mocked(reconcileRecoveries).mockClear()
  const res = response()
  await GET({ query: {}, scope: {} } as never, res as never)
  expect(reconcileRecoveries).not.toHaveBeenCalled()
  expect(res.json.mock.calls[0][0]).toMatchObject({ reconcile_failed: true, recovery_checked_at: null })
})
