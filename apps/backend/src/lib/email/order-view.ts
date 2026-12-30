import { tipSizeLabel } from "../pricing-rules/cart-tip-label"
import type {
  AddressView,
  OrderView,
  PaymentInstructions,
  PaymentView,
} from "../../modules/email/templates/types"
import type { LineItemView } from "../../modules/email/templates/layout"
import type { EmailRuntimeConfig } from "./config"
import { customerOrderUrl } from "./links"
import { formatDate, formatMoney, toNumber } from "./money"

// Everything an order email may read, as an explicit field list for query.graph.
// Payment session `data` is loaded because the instructions come from it, but only the
// whitelisted keys in describePayment() are ever copied into an email.
export const ORDER_EMAIL_FIELDS = [
  "id",
  "display_id",
  "custom_display_id",
  "status",
  "created_at",
  "email",
  "currency_code",
  "metadata",
  "customer_id",
  "customer.first_name",
  "customer.has_account",
  "total",
  "item_subtotal",
  "shipping_total",
  "discount_total",
  "tax_total",
  "items.title",
  "items.variant_title",
  "items.product_title",
  "items.quantity",
  "items.unit_price",
  "items.total",
  "shipping_address.first_name",
  "shipping_address.last_name",
  "shipping_address.address_1",
  "shipping_address.address_2",
  "shipping_address.city",
  "shipping_address.province",
  "shipping_address.postal_code",
  "shipping_methods.name",
  "payment_collections.status",
  "payment_collections.payments.provider_id",
  "payment_collections.payments.captured_at",
  "payment_collections.payments.data",
  "payment_collections.payment_sessions.provider_id",
  "payment_collections.payment_sessions.status",
  "payment_collections.payment_sessions.data",
  // Rewards: the store credit paid on the order shows as its own row (only credit lines with our reference).
  "credit_lines.amount",
  "credit_lines.reference",
]

type Dict = Record<string, unknown>

export type RawOrder = {
  id: string
  delivery_window?: string | null
  display_id?: number | null
  custom_display_id?: string | number | null
  status?: string | null
  created_at?: unknown
  email?: string | null
  currency_code?: string | null
  metadata?: Dict | null
  customer?: { first_name?: string | null; has_account?: boolean | null } | null
  total?: unknown
  item_subtotal?: unknown
  shipping_total?: unknown
  discount_total?: unknown
  tax_total?: unknown
  items?: Array<{
    id?: string
    title?: string | null
    variant_title?: string | null
    product_title?: string | null
    quantity?: unknown
    detail?: { quantity?: unknown } | null
    variant?: {
      inventory_items?: Array<{
        inventory?: { id?: string } | null
        required_quantity?: unknown
      } | null> | null
    } | null
    unit_price?: unknown
    total?: unknown
  } | null> | null
  shipping_address?: {
    first_name?: string | null
    last_name?: string | null
    address_1?: string | null
    address_2?: string | null
    city?: string | null
    province?: string | null
    postal_code?: string | null
  } | null
  shipping_methods?: Array<{ name?: string | null } | null> | null
  credit_lines?: Array<{ amount?: unknown; reference?: string | null } | null> | null
  payment_collections?: Array<{
    status?: string | null
    payments?: Array<{ provider_id?: string | null; captured_at?: unknown; data?: Dict | null } | null> | null
    payment_sessions?: Array<{ provider_id?: string | null; status?: string | null; data?: Dict | null } | null> | null
  } | null> | null
}

/**
 * Orders written by the Convex import are history: no email is ever sent for them, even if
 * an importer re-run replays a payment event.
 *
 * Identified by server-only facts. `metadata` alone proves nothing: cart metadata is
 * buyer-writable and is copied into the order's metadata, so anyone could add a
 * `legacy_*` key to silence their own confirmation. The importer sets
 * `custom_display_id` (the old order number), which no store route can set, and stores
 * the same number as `metadata.legacy_order_number` next to `metadata.legacy_order_id`.
 * All three must agree.
 */
export function isLegacyOrder(order: Pick<RawOrder, "metadata" | "custom_display_id">): boolean {
  const custom = order.custom_display_id
  if (custom === null || custom === undefined || String(custom).trim() === "") {
    return false
  }
  const metadata = order.metadata
  if (!metadata || typeof metadata !== "object") {
    return false
  }
  const legacyId = metadata.legacy_order_id
  const legacyNumber = metadata.legacy_order_number
  return (
    typeof legacyId === "string" &&
    legacyId.trim() !== "" &&
    legacyNumber !== null &&
    legacyNumber !== undefined &&
    String(legacyNumber).trim() === String(custom).trim()
  )
}

export function displayIdOf(order: Pick<RawOrder, "display_id" | "custom_display_id" | "id">): string {
  const custom = order.custom_display_id
  if (custom !== null && custom !== undefined && String(custom).trim() !== "") {
    return String(custom).trim()
  }
  return order.display_id !== null && order.display_id !== undefined ? String(order.display_id) : order.id
}

/** One line of display text: control characters removed, trimmed, at most `max` characters. */
export function singleLine(value: unknown, max = 200): string | null {
  return text(value, max)
}

function text(value: unknown, max = 200): string | null {
  if (typeof value !== "string") {
    return null
  }
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max)
  return cleaned || null
}

function strings(value: unknown, max = 8): string[] {
  return Array.isArray(value)
    ? value.map((v) => text(v, 300)).filter((v): v is string => Boolean(v)).slice(0, max)
    : []
}

const CHAIN_LABELS: Record<string, string> = {
  bitcoin: "Bitcoin",
  ethereum: "Ethereum",
  polygon: "Polygon",
  sepolia: "Sepolia (test network)",
  amoy: "Polygon Amoy (test network)",
}

export type PaymentKind = "crypto" | "cashapp" | "card" | "other"

export function paymentKind(providerId: string | null | undefined): PaymentKind {
  const id = (providerId ?? "").toLowerCase().replace(/[^a-z0-9]/g, "")
  if (id.includes("crypto")) {
    return "crypto"
  }
  if (id.includes("cashapp")) {
    return "cashapp"
  }
  if (id.includes("octo") || id.includes("stripe") || id.includes("card")) {
    return "card"
  }
  return "other"
}

const METHOD_LABELS: Record<PaymentKind, string | null> = {
  crypto: "Crypto",
  cashapp: "Cash App",
  card: "Card",
  other: null,
}

export function paymentMethodLabel(providerId: string | null | undefined): string | null {
  return METHOD_LABELS[paymentKind(providerId)]
}

type Chosen = {
  providerId: string | null
  data: Dict
  captured: boolean
}

function chooseCurrentPayment(order: RawOrder): Chosen {
  const collections = (order.payment_collections ?? []).filter(Boolean) as NonNullable<
    NonNullable<RawOrder["payment_collections"]>[number]
  >[]
  const payments = collections.flatMap((c) => (c.payments ?? []).filter(Boolean)) as NonNullable<
    NonNullable<NonNullable<RawOrder["payment_collections"]>[number]>["payments"]
  >
  const sessions = collections.flatMap((c) => (c.payment_sessions ?? []).filter(Boolean)) as NonNullable<
    NonNullable<NonNullable<RawOrder["payment_collections"]>[number]>["payment_sessions"]
  >
  const captured =
    payments.some((p) => Boolean(p?.captured_at)) ||
    collections.some((c) => c.status === "completed")

  // The payment that exists (authorized) wins; otherwise the live session.
  const payment = payments[0]
  const session =
    sessions.find((s) => s?.status === "authorized" || s?.status === "captured") ??
    sessions.find((s) => s?.status === "pending" || s?.status === "requires_more") ??
    sessions[sessions.length - 1]
  const providerId = payment?.provider_id ?? session?.provider_id ?? null
  const sameProvider = session && session.provider_id === providerId
  const data = ((sameProvider ? session?.data : undefined) ?? payment?.data ?? session?.data ?? {}) as Dict
  return { providerId, data, captured }
}

/**
 * Method-specific payment section. Crypto and Cash App read the amount and reference
 * from the payment session data through a field whitelist; anything else in `data`
 * (verification signatures, transaction internals, ids) is never copied.
 *
 * Cash App (src/modules/cashapp-payment CashAppSessionData): cashtag, amount (decimal string),
 * reference, pay_url (cash.app links only), expires_at. Nothing else is read.
 */
export function describePayment(order: RawOrder): PaymentView {
  const { providerId, data, captured } = chooseCurrentPayment(order)
  const kind = paymentKind(providerId)
  const methodLabel = METHOD_LABELS[kind]
  const currency = order.currency_code ?? "usd"

  let instructions: PaymentInstructions | null = null
  let paid = captured

  if (kind === "crypto") {
    const verified = Boolean(data.verification)
    paid = captured || verified
    const symbol = text(data.symbol, 12)
    const amount = text(data.amount_display, 40)
    const address = text(data.address, 120)
    if (symbol && amount && address) {
      const chain = text(data.chain, 24)?.toLowerCase() ?? ""
      instructions = {
        kind: "crypto",
        paid,
        symbol,
        network: CHAIN_LABELS[chain] ?? (chain || "the selected network"),
        amount,
        address,
        expiresAt: formatDate(data.expires_at),
        reference: text(data.reference, 80),
        notes: strings(data.payment_notes),
      }
    }
  } else if (kind === "cashapp") {
    // Only the keys the Cash App provider writes on every session write
    // (CASHAPP_SESSION_KEYS). Medusa merges client-sent session data with the
    // provider's, so any other key may have been written by the buyer.
    const cashtag = text(data.cashtag, 40)
    const payUrl = text(data.pay_url, 300)
    const amountDecimal = text(data.amount, 20)
    instructions = {
      kind: "cashapp",
      paid,
      cashtag: cashtag ? (cashtag.startsWith("$") ? cashtag : `$${cashtag}`) : null,
      // data.amount is the exact decimal string the customer must send ("54.98").
      amount:
        amountDecimal && Number.isFinite(Number(amountDecimal))
          ? formatMoney(Number(amountDecimal), currency)
          : formatMoney(order.total, currency),
      reference: text(data.reference, 80),
      payUrl: payUrl && /^https:\/\/cash\.app\//i.test(payUrl) ? payUrl : null,
      expiresAt: formatDate(data.expires_at),
      notes: [],
    }
  }

  return { methodLabel, paid, instructions }
}

function addressView(order: RawOrder): AddressView | null {
  const a = order.shipping_address
  if (!a) {
    return null
  }
  const name = [a.first_name, a.last_name].map((s) => text(s, 80)).filter(Boolean).join(" ") || null
  const street = [a.address_1, a.address_2].map((s) => text(s, 120)).filter(Boolean).join(", ")
  const cityLine = [
    [text(a.city, 80), text(a.province, 40)].filter(Boolean).join(", "),
    text(a.postal_code, 20),
  ]
    .filter(Boolean)
    .join(" ")
  const lines = [street, cityLine].filter(Boolean)
  return name || lines.length ? { name, lines } : null
}

// The size words the shop uses everywhere ("1 oz", "3.5 g"); a title that is not a plain size stays as it is.
const emailSize = (title: string) => (/^\s*(\d*\.?\d+)?\s*(oz|g)\s*$/i.test(title) ? tipSizeLabel({ title: /^\s*oz\s*$/i.test(title) ? "1oz" : title }) : title)

export function buildOrderView(order: RawOrder, config: Pick<EmailRuntimeConfig, "storefrontUrl" | "backendUrl">): OrderView {
  const currency = order.currency_code ?? "usd"
  const items: LineItemView[] = (order.items ?? [])
    .filter((i): i is NonNullable<typeof i> => Boolean(i))
    .map((i) => {
      const variant = text(i.variant_title, 120)
      const title = text(i.product_title, 160) ?? text(i.title, 160) ?? "Item"
      return {
        title,
        variant: variant && variant.toLowerCase() !== "default" ? emailSize(variant) : null,
        quantity: toNumber(i.quantity),
        unitPrice: formatMoney(i.unit_price, currency),
        total: formatMoney(i.total, currency),
      }
    })

  const totals: Array<[string, string]> = [["Subtotal", formatMoney(order.item_subtotal, currency)]]
  const shipping = toNumber(order.shipping_total)
  totals.push(["Shipping", shipping > 0 ? formatMoney(shipping, currency) : "Free"])
  if (toNumber(order.discount_total) > 0) {
    totals.push(["Discount", `-${formatMoney(order.discount_total, currency)}`])
  }
  // Prices include tax (owner decision 2026-10-17): no tax row to add up, the total line says so.
  // Deals & fees: the crypto discount and the Cash App fee are credit lines on the order (src/lib/pricing-rules/payment-method.ts).
  for (const line of order.credit_lines ?? []) {
    const amount = Math.abs(toNumber(line?.amount))
    if (line?.reference === "payment_method_discount" && amount > 0) {
      totals.push(["Crypto discount", `-${formatMoney(amount, currency)}`])
    } else if (line?.reference === "payment_method_fee" && amount > 0) {
      totals.push(["Cash App fee", `+${formatMoney(amount, currency)}`])
    }
  }
  const storeCredit = (order.credit_lines ?? []).reduce(
    (sum, line) => (line?.reference === "store-credit" ? sum + toNumber(line.amount) : sum),
    0
  )
  if (storeCredit > 0) {
    totals.push(["Store credit", `-${formatMoney(storeCredit, currency)}`])
  }
  totals.push(["Total (tax included)", formatMoney(order.total, currency)])

  const address = addressView(order)
  const firstName =
    text(order.shipping_address?.first_name, 60) ?? text(order.customer?.first_name, 60) ?? null

  return {
    id: order.id,
    displayId: displayIdOf(order),
    firstName,
    placedOn: formatDate(order.created_at),
    items,
    totals,
    total: formatMoney(order.total, currency),
    ...(order.delivery_window ? { deliveryWindow: order.delivery_window } : {}),
    shippingMethod: text(order.shipping_methods?.[0]?.name, 120),
    address,
    payment: describePayment(order),
    // Only account holders can open an order page; guests get everything in the email.
    viewUrl: order.customer?.has_account ? customerOrderUrl(config, order.id) : null,
  }
}
