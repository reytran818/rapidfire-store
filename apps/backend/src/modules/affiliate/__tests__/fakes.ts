// In-memory stand-ins for the affiliate module service and the container, so the orchestration (attribution,
// referral creation, reconcile, payouts) is tested without a database. The fake enforces the same unique keys as the
// real tables and throws the same Postgres error code.
import { Modules } from "@medusajs/framework/utils"
import { fakeReturns } from "../../../lib/loyalty/__tests__/fakes"
import { toCents } from "../lib/money"
import type { RefundAllocation } from "../../loyalty/lib/refund-allocation"

type Row = Record<string, any>

function dup(): never {
  throw Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505" })
}

function match(row: Row, filters: Row): boolean {
  return Object.entries(filters).every(([k, v]) => {
    if (v && typeof v === "object" && "$gte" in v) return new Date(row[k]) >= v.$gte
    if (Array.isArray(v)) return v.includes(row[k])
    return row[k] === v
  })
}

let seq = 0

class Table {
  rows: Row[] = []
  constructor(
    private prefix: string,
    private unique: string[] = []
  ) {}
  create(data: Row): Row {
    for (const key of this.unique) {
      if (this.rows.some((r) => r[key] === data[key])) dup()
    }
    const row: Row = { id: `${this.prefix}_${++seq}`, created_at: new Date(), ...data }
    this.rows.push(row)
    return row
  }
  update(data: Row): Row {
    const row = this.rows.find((r) => r.id === data.id)!
    Object.assign(row, data)
    return row
  }
  list(filters: Row = {}, config: { take?: number; skip?: number } = {}) {
    return this.rows.filter((r) => match(r, filters)).slice(config.skip ?? 0, (config.skip ?? 0) + (config.take ?? 1000))
  }
}

export class FakeAffiliateService {
  affiliates = new Table("aff")
  codes = new Table("code", ["code_key"])
  attributions = new Table("att", ["cart_id"])
  referrals = new Table("ref", ["order_id"])
  ledger = new Table("led", ["idempotency_key"])
  payouts = new Table("pay")
  clicks: Record<string, number> = {}
  settings = { program_enabled: true, default_rate_percent: 10, attribution_window_days: 30, hold_days: 30, allow_checkout_code: true, accept_applications: true }

  private financialLock = new FakeLocking()
  withFinancialTransaction = async <T>(affiliateId: string, run: (context: object) => Promise<T>): Promise<T> =>
    this.financialLock.execute(affiliateId, async () => {
      const tables = [this.referrals, this.ledger, this.payouts]
      const snapshots = tables.map((table) => table.rows.map((row) => ({ row, data: { ...row } })))
      try {
        return await run({})
      } catch (error) {
        tables.forEach((table, i) => {
          table.rows = snapshots[i].map(({ row, data }) => {
            for (const key of Object.keys(row)) delete row[key]
            return Object.assign(row, data)
          })
        })
        throw error
      }
    })

  getSettings = async () => ({ ...this.settings, key: "default" })
  listAffiliates = async (f?: Row, c?: any) => this.affiliates.list(f, c)
  createAffiliates = async (d: Row) => this.affiliates.create(d)
  updateAffiliates = async (d: Row) => this.affiliates.update(d)
  listAffiliateCodes = async (f?: Row, c?: any) => this.codes.list(f, c)
  createAffiliateCodes = async (d: Row) => this.codes.create(d)
  listAffiliateCartAttributions = async (f?: Row, c?: any) => this.attributions.list(f, c)
  createAffiliateCartAttributions = async (d: Row) => this.attributions.create(d)
  updateAffiliateCartAttributions = async (d: Row) => this.attributions.update(d)
  listAffiliateReferrals = async (f?: Row, c?: any) => this.referrals.list(f, c)
  createAffiliateReferrals = async (d: Row) => this.referrals.create({ status: "pending", refunded_ratio: 0, ...d })
  updateAffiliateReferrals = async (d: Row) => this.referrals.update(d)
  listAffiliateLedgerEntries = async (f?: Row, c?: any) => this.ledger.list(f, c)
  createAffiliateLedgerEntries = async (d: Row) => this.ledger.create(d)
  listAffiliatePayouts = async (f?: Row, c?: any) => this.payouts.list(f, c)
  createAffiliatePayouts = async (d: Row) => this.payouts.create(d)

  seedAffiliate(over: Row = {}, codeOver: Row = {}) {
    const affiliate = this.affiliates.create({ name: "Aff", email: "aff@example.test", customer_id: null, status: "active", commission_rate_percent: null, ...over })
    const code = this.codes.create({ affiliate_id: affiliate.id, code: "Spring", code_key: "spring", active: true, promotion_code: null, ...codeOver })
    return { affiliate, code }
  }
}

export type FakeOrder = Row

/** A per-key mutex like the locking module: callers on the same key run one after another. */
class FakeLocking {
  private tails = new Map<string, Promise<unknown>>()
  async execute<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve()
    const run = prev.then(fn, fn)
    this.tails.set(key, run.catch(() => null))
    return run
  }
}

export function fakeScope(
  service: FakeAffiliateService,
  orders: Record<string, FakeOrder>,
  carts: Record<string, Row> = {},
  customers: Record<string, Row> = {},
  options: { locking?: boolean } = {}
) {
  const query = {
    graph: async ({ entity, filters }: { entity: string; filters?: Row }) => {
      if (entity === "order") return { data: orders[filters!.id] ? [orders[filters!.id]] : [] }
      if (entity === "cart") return { data: carts[filters!.id] ? [carts[filters!.id]] : [] }
      if (entity === "order_cart") {
        const ids: string[] = filters!.cart_id
        return { data: Object.values(orders).filter((o) => ids.includes(o.cart?.id)).map((o) => ({ order_id: o.id, cart_id: o.cart.id })) }
      }
      if (entity === "customer") return { data: customers[filters!.id] ? [customers[filters!.id]] : [] }
      return { data: [] }
    },
  }
  const registry: Record<string, unknown> = { affiliate: service, query, [Modules.ORDER]: fakeReturns(orders), logger: { info() {}, warn() {}, error() {} } }
  if (options.locking) registry.locking = new FakeLocking()
  return {
    resolve: (key: string) => {
      if (!(key in registry)) throw new Error(`not registered: ${key}`)
      return registry[key] as never
    },
  }
}

/** A paid, uncancelled order as the Medusa query returns it. */
export function makeOrder(over: Row = {}): FakeOrder {
  return {
    id: "order_1",
    display_id: 1042,
    custom_display_id: null,
    status: "pending",
    created_at: new Date("2026-10-01T12:00:00Z"),
    email: "buyer@example.test",
    currency_code: "usd",
    metadata: null,
    customer_id: "cus_buyer",
    item_subtotal: 100,
    discount_subtotal: 0,
    items: [{ discount_subtotal: over.discount_subtotal ?? 0 }],
    shipping_total: 12.99,
    tax_total: 0,
    total: 112.99,
    cart: { id: "cart_1" },
    payment_collections: [
      {
        status: "not_paid",
        captured_amount: 0,
        refunded_amount: 0,
        payments: [{ captures: [] }],
      },
    ],
    ...over,
  }
}

export function paid(order: FakeOrder, at = "2026-10-01T12:05:00Z", refunded = 0, allocation?: RefundAllocation): FakeOrder {
  order.payment_collections = [
    {
      status: "completed",
      captured_amount: order.total,
      refunded_amount: refunded,
      payments: [{ captures: [{ created_at: at }], refunds: refunded ? [{ id: "refund_fixture", amount: refunded,
        metadata: { rewards_allocation: allocation ?? { items_cents: toCents(refunded), shipping_cents: 0, tax_cents: 0, return_links: [] } },
      }] : [] }],
    },
  ]
  return order
}
