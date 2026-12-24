import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { CASHAPP_LEDGER_MODULE } from "../ledger"
import { medusaAmountToCents } from "./amount"
import type { CashAppLedger, CashAppPaymentRecord } from "./ledger-types"
import { isCashAppProviderId } from "./session"

// Loads everything the staff and customer flows need about one Cash App
// payment: the Medusa payment (source of truth for captured / canceled), its
// order, and the cashAppLedger row (reference, customer report, audit fields).

export type LoadedOrder = {
  id: string
  display_id: number | null
  status: string | null
  email: string | null
  created_at: string
  active_fulfillments: number
  /** All providers and collections, retained for whole-order cancellation safety. */
  payments?: Array<Pick<LoadedPayment, "id" | "captured_at" | "canceled_at" | "capture_count">>
}

export type LoadedPayment = {
  id: string
  provider_id: string
  amount_cents: number
  currency_code: string
  captured_at: string | null
  canceled_at: string | null
  payment_collection_id: string | null
  payment_collection_status?: string | null
  payment_session_id: string | null
  reference: string | null
  captured_by: string | null
  /** Capture rows on the payment. Partial captures leave captured_at empty but still count. */
  capture_count: number
}

export type LoadedCashApp = {
  payment: LoadedPayment
  order: LoadedOrder | null
  record: CashAppPaymentRecord | null
}

type RawPayment = {
  id: string
  provider_id: string
  amount: unknown
  raw_amount?: { value: string } | null
  currency_code: string
  captured_at?: Date | string | null
  canceled_at?: Date | string | null
  payment_collection_id?: string | null
  payment_collection?: { status?: string | null; order?: { id: string } | null } | null
  payment_session_id?: string | null
  data?: Record<string, unknown> | null
  captures?: Array<{ id?: string; created_by?: string | null; created_at?: Date | string } | null> | null
}

type RawOrder = {
  id: string
  display_id?: number | null
  status?: string | null
  email?: string | null
  created_at: Date | string
  fulfillments?: Array<{ id: string; canceled_at?: Date | string | null } | null> | null
  payment_collections?: Array<{ id: string; payments?: RawPayment[] | null } | null> | null
}

const iso = (value: Date | string | null | undefined): string | null =>
  value ? new Date(value).toISOString() : null

export const PAYMENT_FIELDS = [
  "id",
  "provider_id",
  "amount",
  "raw_amount",
  "currency_code",
  "captured_at",
  "canceled_at",
  "payment_collection_id",
  "payment_collection.status",
  "payment_session_id",
  "data",
  "created_at",
  "captures.id",
  "captures.created_by",
  "captures.created_at",
]

export const ORDER_FIELDS = [
  "id",
  "display_id",
  "status",
  "email",
  "created_at",
  "fulfillments.id",
  "fulfillments.canceled_at",
]

export function toLoadedPayment(raw: RawPayment): LoadedPayment {
  const reference = typeof raw.data?.reference === "string" ? raw.data.reference : null
  const capture = (raw.captures ?? []).find((c) => c?.created_by)
  return {
    id: raw.id,
    provider_id: raw.provider_id,
    amount_cents: medusaAmountToCents((raw.raw_amount ?? raw.amount) as never),
    currency_code: raw.currency_code,
    captured_at: iso(raw.captured_at),
    canceled_at: iso(raw.canceled_at),
    payment_collection_id: raw.payment_collection_id ?? null,
    payment_collection_status: raw.payment_collection?.status ?? null,
    payment_session_id: raw.payment_session_id ?? null,
    reference,
    captured_by: capture?.created_by ?? null,
    capture_count: (raw.captures ?? []).filter(Boolean).length,
  }
}

export function toLoadedOrder(raw: RawOrder): LoadedOrder {
  return {
    id: raw.id,
    display_id: raw.display_id ?? null,
    status: raw.status ?? null,
    email: raw.email ?? null,
    created_at: new Date(raw.created_at).toISOString(),
    active_fulfillments: (raw.fulfillments ?? []).filter((f) => f && !f.canceled_at).length,
    payments: (raw.payment_collections ?? []).flatMap((pc) => pc?.payments ?? []).map((payment) => ({
      id: payment.id,
      captured_at: iso(payment.captured_at),
      canceled_at: iso(payment.canceled_at),
      capture_count: (payment.captures ?? []).filter(Boolean).length,
    })),
  }
}

/** The Cash App payment of an order that matters: the newest one that is not canceled, else the newest. */
export function pickCashAppPayment(payments: RawPayment[]): RawPayment | undefined {
  const cashApp = payments.filter((p) => isCashAppProviderId(p.provider_id))
  const byNewest = [...cashApp].reverse()
  return byNewest.find((p) => !p.canceled_at) ?? byNewest[0]
}

export function resolveLedger(container: MedusaContainer): CashAppLedger {
  return container.resolve<CashAppLedger>(CASHAPP_LEDGER_MODULE)
}

export async function findRecord(
  ledger: CashAppLedger,
  payment: Pick<LoadedPayment, "reference" | "payment_session_id">
): Promise<CashAppPaymentRecord | null> {
  if (payment.reference) {
    const [row] = await ledger.listCashAppPayments({ reference: payment.reference }, { take: 1 })
    if (row) {
      return row
    }
  }
  if (payment.payment_session_id) {
    const [row] = await ledger.listCashAppPayments(
      { payment_session_id: payment.payment_session_id },
      { take: 1, order: { created_at: "DESC" } }
    )
    return row ?? null
  }
  return null
}

async function queryOrders(container: MedusaContainer, filters: Record<string, unknown>) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "order",
    fields: [...ORDER_FIELDS, ...PAYMENT_FIELDS.map((f) => `payment_collections.payments.${f}`)],
    filters,
  })
  return data as unknown as RawOrder[]
}

export async function loadCashAppByOrder(
  container: MedusaContainer,
  orderId: string
): Promise<LoadedCashApp | null> {
  const [order] = await queryOrders(container, { id: orderId })
  if (!order) {
    return null
  }
  const payments = (order.payment_collections ?? []).flatMap((pc) => pc?.payments ?? [])
  const raw = pickCashAppPayment(payments)
  if (!raw) {
    return null
  }
  const payment = toLoadedPayment(raw)
  const record = await findRecord(resolveLedger(container), payment)
  return { payment, order: toLoadedOrder(order), record }
}

export async function loadCashAppByPayment(
  container: MedusaContainer,
  paymentId: string
): Promise<LoadedCashApp> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const { data } = await query.graph({
    entity: "payment",
    fields: [...PAYMENT_FIELDS, "payment_collection.order.id"],
    filters: { id: paymentId },
  })
  const raw = data[0] as unknown as RawPayment | undefined
  if (!raw) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, `Payment ${paymentId} was not found`)
  }
  if (!isCashAppProviderId(raw.provider_id)) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This is not a Cash App payment")
  }
  const payment = toLoadedPayment(raw)
  const orderId = raw.payment_collection?.order?.id
  const [order] = orderId ? await queryOrders(container, { id: orderId }) : []
  const record = await findRecord(resolveLedger(container), payment)
  return { payment, order: order ? toLoadedOrder(order) : null, record }
}
