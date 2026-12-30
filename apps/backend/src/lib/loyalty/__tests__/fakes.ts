import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { LOYALTY_MODULE } from "../../../modules/loyalty"
import { planRepay, planTakeBack } from "../../../modules/loyalty/lib/redeem"
import { DEFAULT_LOYALTY_SETTINGS, resolveSettings, type LoyaltySettings } from "../../../modules/loyalty/lib/settings"

// In-memory stand-in for the loyalty module service and the container, so the orchestration (earning, refund reversal,
// hold period, clawback, redemption) is unit tested without a database. It enforces what the real SQL does: the
// ledger key is unique, a balance never goes negative, a take-back beyond the balance becomes a clawback.
type Row = Record<string, any>
let seq = 0

function match(row: Row, filters: Row): boolean {
  return Object.entries(filters).every(([k, v]) => {
    if (v && typeof v === "object" && !Array.isArray(v) && "$gte" in v) return new Date(row[k]) >= v.$gte
    if (Array.isArray(v)) return v.includes(row[k])
    return row[k] === v
  })
}

export class FakeLoyaltyService {
  settings: LoyaltySettings = resolveSettings({ ...DEFAULT_LOYALTY_SETTINGS, program_enabled: true })
  accounts: Row[] = []
  ledger: Row[] = []
  earnings: Row[] = []
  holds: Row[] = []

  friendTransaction = async (work: (db: { execute: () => Promise<unknown[]> }) => Promise<unknown>) =>
    work({ execute: async () => [] })
  getSettings = async () => this.settings
  getOrCreate = async ({ customer_id }: { customer_id: string }) => {
    let account = this.accounts.find((a) => a.customer_id === customer_id)
    if (!account) {
      account = { id: `acc_${++seq}`, customer_id, store_credit_cents: 0, clawback_cents: 0 }
      this.accounts.push(account)
      return { account, created: true }
    }
    return { account, created: false }
  }
  listLoyaltyAccounts = async (f: Row = {}, c: any = {}) => this.accounts.filter((r) => match(r, f)).slice(c.skip ?? 0, (c.skip ?? 0) + (c.take ?? 1000))
  listLoyaltyEarnings = async (f: Row = {}, c: any = {}) => this.earnings.filter((r) => match(r, f)).slice(c.skip ?? 0, (c.skip ?? 0) + (c.take ?? 1000))
  createLoyaltyEarnings = async (d: Row) => {
    if (this.earnings.some((e) => e.order_id === d.order_id)) {
      throw Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505" })
    }
    const row = { id: `ern_${++seq}`, created_at: new Date(), ...d }
    this.earnings.push(row)
    return row
  }
  updateLoyaltyEarnings = async (d: Row) => Object.assign(this.earnings.find((e) => e.id === d.id)!, d)
  listLoyaltyLedgerEntries = async (f: Row = {}, c: any = {}) => this.ledger.filter((r) => match(r, f)).slice(c.skip ?? 0, (c.skip ?? 0) + (c.take ?? 1000))

  settleEarning = async (input: Row) => {
    const row = this.earnings.find((e) => e.id === input.earning_id)!
    const entries = this.ledger.filter((e) => e.idempotency_key?.startsWith(`earn:${row.order_id}:`))
    let applied = entries.reduce((sum, e) => sum + e.delta_credit_cents - (e.delta_clawback_cents ?? 0), 0)
    let seq = entries.reduce((max, e) => Math.max(max, Number(e.idempotency_key.split(":").pop())), 0)
    const delta = input.released || applied > input.target_cents ? input.target_cents - applied : 0
    if (delta) {
      const result = await this.adjust({ account_id: row.account_id, delta_credit_cents: delta, clawback_mode: delta > 0 ? "repay" : "take_back", idempotency_key: `earn:${row.order_id}:${seq + 1}`, reason: delta > 0 ? "earned" : "earn_reversed" })
      applied += result.entry.delta_credit_cents - (result.entry.delta_clawback_cents ?? 0)
      seq++
    }
    const status = input.reversed ? "reversed" : applied > 0 || input.released ? "available" : "pending"
    const changed = applied !== row.applied_cents || seq !== row.seq || status !== row.status || input.target_cents !== row.target_cents
    Object.assign(row, { applied_cents: applied, seq, status, target_cents: input.target_cents })
    return { changed, status }
  }

  adjust = async (input: Row) => {
    const key = input.idempotency_key as string | undefined
    const account = this.accounts.find((a) => a.id === input.account_id)!
    if (key) {
      const existing = this.ledger.find((e) => e.idempotency_key === key)
      if (existing) return { account, entry: existing, duplicate: true }
    }
    let credit = Math.round(input.delta_credit_cents ?? 0)
    let claw = 0
    if (input.clawback_mode === "repay") {
      const plan = planRepay(account.clawback_cents, credit)
      credit = plan.toBalanceCents
      claw = plan.repayCents ? -plan.repayCents : 0
    } else if (input.clawback_mode === "take_back") {
      const plan = planTakeBack(account.store_credit_cents, -credit)
      credit = plan.debitCents ? -plan.debitCents : 0
      claw = plan.clawbackCents
    }
    if (account.store_credit_cents + credit < 0) throw new Error("Loyalty balance cannot go below zero")
    account.store_credit_cents += credit
    account.clawback_cents += claw
    const entry = {
      id: `ent_${++seq}`,
      account_id: account.id,
      delta_credit_cents: credit,
      delta_clawback_cents: claw,
      idempotency_key: key ?? null,
      reason: input.reason,
      metadata: input.metadata ?? null,
    }
    this.ledger.push(entry)
    return { account, entry, duplicate: false }
  }
}

export type FakeOrders = Record<string, Row>

/** The order module's reads of the returns, answered from the made-up orders; `rounds` holds each time something was received. */
export const fakeReturns = (orders: FakeOrders) => ({
  listReturns: async ({ order_id }: Row) => (orders[order_id]?.returns ?? []).map(({ items: _lines, ...row }: Row) => row),
  listReturnItems: async ({ return_id }: Row) => Object.values(orders).flatMap((order) => order.returns ?? [])
    .filter((row: Row) => return_id.includes(row.id)).flatMap((row: Row) => (row.items ?? []).map((line: Row) => ({ ...line, return_id: row.id }))),
  listOrderChanges: async ({ return_id }: Row) => Object.values(orders).flatMap((order) => order.rounds ?? []).filter((row: Row) => return_id.includes(row.return_id)),
})

export function makeScope(service: FakeLoyaltyService, orders: FakeOrders = {}) {
  const links: Row[] = []
  const query = {
    graph: async ({ entity, filters, pagination }: { entity: string; filters?: Row; pagination?: Row }) => {
      if (entity === "capture") {
        const rows = Object.values(orders).flatMap((order) => order.payment_collections.flatMap((collection: Row) =>
          collection.payments.flatMap((payment: Row) => payment.captures.map((capture: Row, index: number) => ({
            id: `capture_${order.id}_${index}`, created_at: capture.created_at,
            payment: { payment_collection: { order: { id: order.id } } },
          }))))).filter((row) => new Date(row.created_at) >= filters!.created_at.$gte)
          .sort((a, b) => a.id.localeCompare(b.id))
        return { data: rows.slice(pagination?.skip ?? 0, (pagination?.skip ?? 0) + (pagination?.take ?? 500)) }
      }
      if (entity === "order") {
        const ids = Array.isArray(filters?.id) ? filters!.id : filters?.id ? [filters.id] : Object.keys(orders)
        let rows = ids.map((id: string) => orders[id]).filter(Boolean)
        if (pagination) {
          rows = rows.filter((row: Row) => !filters?.created_at || new Date(row.created_at) >= filters.created_at.$gte)
          rows.sort((a: Row, b: Row) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
          rows = rows.slice(pagination.skip ?? 0, (pagination.skip ?? 0) + pagination.take)
        }
        return { data: rows }
      }
      if (entity === "customer") {
        const id = filters?.id
        return { data: [{ id, loyalty_account: links.some((l) => l.customer_id === id) ? { id: "linked" } : null }] }
      }
      return { data: [] }
    },
  }
  const link = { create: async (d: Row) => links.push({ customer_id: d.customer?.customer_id ?? Object.values(d)[0]?.customer_id }) }
  const scope = {
    resolve: (key: string) => {
      if (key === LOYALTY_MODULE) return service
      if (key === ContainerRegistrationKeys.QUERY) return query
      if (key === ContainerRegistrationKeys.LINK) return link
      if (key === Modules.ORDER) return fakeReturns(orders)
      if (key === ContainerRegistrationKeys.LOGGER) return { info() {}, warn() {}, error() {} }
      throw new Error(`Could not resolve ${key}`)
    },
  }
  return { scope, links }
}

/** An order as the rewards reader returns it (money in dollars, like Medusa). */
export function makeOrder(o: {
  id?: string
  customer_id?: string | null
  status?: string
  items?: number
  discount?: number
  shipping?: number
  credit?: number
  captured?: number | null
  refunded?: number
  capturedAt?: string
  displayId?: number
  legacy?: boolean
  createdAt?: string
}): Row {
  const items = o.items ?? 100
  const shipping = o.shipping ?? 12.99
  const discount = o.discount ?? 0
  const credit = o.credit ?? 0
  const total = Math.round((items - discount + shipping - credit) * 100) / 100
  const captured = o.captured === undefined ? total : o.captured
  return {
    id: o.id ?? "order_1",
    display_id: o.displayId ?? 101,
    custom_display_id: o.legacy ? "1234" : null,
    status: o.status ?? "pending",
    created_at: o.createdAt ?? "2026-10-11T10:00:00Z",
    email: "buyer@example.com",
    currency_code: "usd",
    metadata: o.legacy ? { legacy_order_id: "x", legacy_order_number: "1234" } : {},
    customer_id: o.customer_id === undefined ? "cus_1" : o.customer_id,
    customer: { id: o.customer_id ?? "cus_1", has_account: !!(o.customer_id === undefined || o.customer_id) },
    item_subtotal: items,
    discount_subtotal: discount,
    shipping_total: shipping,
    tax_total: 0,
    total,
    cart: { id: "cart_1" },
    items: [],
    credit_lines: credit ? [{ amount: credit, reference: "store-credit", reference_id: "loyhld_1" }] : [],
    payment_collections: [
      {
        status: "authorized",
        captured_amount: captured ?? 0,
        refunded_amount: o.refunded ?? 0,
        payments: captured
          ? [{ captured_at: o.capturedAt ?? "2026-10-11T10:05:00Z", canceled_at: null, captures: [{ created_at: o.capturedAt ?? "2026-10-11T10:05:00Z" }] }]
          : [{ captured_at: null, canceled_at: null, captures: [] }],
      },
    ],
  }
}
