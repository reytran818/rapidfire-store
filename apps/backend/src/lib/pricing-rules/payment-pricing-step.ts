import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { isCryptoPaymentsEnabled } from "../crypto-payments"
import { cartMoneyHasMoved } from "./guard"
import { amountToCents } from "./money"
import {
  AppliedPaymentAdjustment,
  PaymentAdjustment,
  appliedPaymentAdjustments,
  computePaymentAdjustment,
  creditLineFor,
  isPaymentPricingCreditLine,
} from "./payment-method"
import { loadDealsFeesSettings } from "./settings-store"

type CreditLineRow = {
  id: string
  amount?: unknown
  reference?: string | null
  reference_id?: string | null
  metadata?: Record<string, unknown> | null
}

type SessionRow = { id: string; provider_id?: string | null; status?: string | null; data?: Record<string, unknown> | null }

type CartForPricing = {
  id: string
  completed_at?: unknown
  item_total?: unknown
  shipping_total?: unknown
  credit_lines?: CreditLineRow[] | null
  payment_collection?: { id: string; payment_sessions?: SessionRow[] | null } | null
}

type CreditLineApi = {
  createCreditLines(data: unknown): Promise<unknown>
  deleteCreditLines(ids: string[]): Promise<void>
}

const FIELDS = [
  "id",
  "completed_at",
  "item_total",
  "shipping_total",
  "credit_lines.id",
  "credit_lines.amount",
  "credit_lines.reference",
  "credit_lines.reference_id",
  "credit_lines.metadata",
  "payment_collection.id",
  "payment_collection.payment_sessions.id",
  "payment_collection.payment_sessions.provider_id",
  "payment_collection.payment_sessions.status",
  "payment_collection.payment_sessions.data",
]

export async function loadCartForPricing(container: Pick<MedusaContainer, "resolve">, cartId: string): Promise<CartForPricing | null> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as {
    graph(args: Record<string, unknown>): Promise<{ data: unknown[] }>
  }
  const { data } = await query.graph({ entity: "cart", fields: FIELDS, filters: { id: cartId } })
  return (data[0] as CartForPricing | undefined) ?? null
}

/** The provider this cart's payment is for: an active session wins, then the provider of the existing line. */
export function inferProviderId(cart: CartForPricing): string | null {
  const sessions = cart.payment_collection?.payment_sessions ?? []
  const live = sessions.find((s) => s.provider_id && s.status !== "canceled" && s.status !== "error")
  if (live?.provider_id) {
    return live.provider_id
  }
  const line = (cart.credit_lines ?? []).find(isPaymentPricingCreditLine)
  return line?.reference_id ?? null
}

/** True when the lines on the cart already are the expected adjustment (or there are none and none is due). */
export function linesMatch(applied: AppliedPaymentAdjustment[], expected: PaymentAdjustment | null): boolean {
  if (!expected) {
    return applied.length === 0
  }
  return (
    applied.length === 1 &&
    applied[0].kind === expected.kind &&
    applied[0].amount_cents === expected.amount_cents &&
    applied[0].provider_id === expected.provider_id
  )
}

/**
 * Brings the cart's payment-method credit line in line with the provider and the cart's current
 * totals. `providerId` undefined = infer it (refresh hook); null = no provider (clear).
 * Idempotent: writes nothing when the line is already right. Returns the adjustment now applied.
 */
export async function syncPaymentMethodPricing(
  container: MedusaContainer,
  cartId: string,
  providerId?: string | null
): Promise<{ changed: boolean; adjustment: PaymentAdjustment | null }> {
  const cart = await loadCartForPricing(container, cartId)
  if (!cart || cart.completed_at) {
    return { changed: false, adjustment: null }
  }
  // Disabling admission must not remove a recorded discount or reprice any cart already holding money.
  if (!isCryptoPaymentsEnabled() && cartMoneyHasMoved(cart.payment_collection?.payment_sessions)) {
    return { changed: false, adjustment: null }
  }
  const settings = await loadDealsFeesSettings(container)
  const provider = providerId === undefined ? inferProviderId(cart) : providerId
  const expected = computePaymentAdjustment({
    providerId: provider,
    itemTotalCents: amountToCents(cart.item_total),
    shippingTotalCents: amountToCents(cart.shipping_total),
    settings,
  })
  const lines = (cart.credit_lines ?? []).filter(isPaymentPricingCreditLine)
  const applied = appliedPaymentAdjustments(lines, amountToCents)
  if (linesMatch(applied, expected)) {
    return { changed: false, adjustment: expected }
  }
  const cartModule = container.resolve(Modules.CART) as unknown as CreditLineApi
  if (lines.length) {
    await cartModule.deleteCreditLines(lines.map((l) => l.id))
  }
  if (expected) {
    await cartModule.createCreditLines([{ cart_id: cartId, ...creditLineFor(expected) }])
  }
  return { changed: true, adjustment: expected }
}
