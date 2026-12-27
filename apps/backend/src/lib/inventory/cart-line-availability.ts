import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { cartMoneyHasMoved } from "../pricing-rules/guard"
import { alertStaff, PAID_CART_UNAVAILABLE_PRODUCT_KIND, warnLine } from "./pool-stock-alert"
import { holdsMoneyAtCompletion } from "./pool-stock-core"

// "Line still sold" guard. Medusa checks a product's status only when a line is ADDED to a cart; nothing checks it again
// at payment start or at completion, so a cart whose product staff have since unpublished (or taken out of the cart's
// sales channel) would still become an order. This guard reads every line (bundle lines too) and refuses while nothing
// is paid. Money that has moved is never refused (house rule): the order is placed and staff are told.
//
// Runs in runCheckoutGuards BEFORE the pool-stock guard (which stays LAST) and in pricing-rules/pre-money.ts.

type Query = { graph(args: Record<string, unknown>): Promise<{ data: unknown[] }> }
type Resolver = Pick<MedusaContainer, "resolve">
type Sessions = Array<Record<string, unknown> | null> | null | undefined

type CartRow = {
  sales_channel_id?: string | null
  completed_at?: unknown
  payment_collection?: { payment_sessions?: Sessions } | null
  items?: Array<{
    id?: string
    title?: string | null
    product_title?: string | null
    product_id?: string | null
    variant_id?: string | null
    variant?: { id?: string | null; deleted_at?: unknown } | null
  }> | null
}
type ProductRow = { id: string; status?: string | null; title?: string | null; sales_channels?: Array<{ id: string } | null> | null }

const READ_FAILED_MESSAGE = "We could not check your cart just now. Please try again in a moment."

export type UnavailableLine = { line_id: string | null; product_id: string; title: string; reason: "not_published" | "not_in_channel" | "missing" | "variant_missing" }

/** Pure: which lines are no longer sold. A product or size (variant) missing from the read, or soft-deleted, counts as gone. */
export function unavailableLines(
  items: NonNullable<CartRow["items"]>,
  products: ProductRow[],
  salesChannelId: string | null | undefined
): UnavailableLine[] {
  const byId = new Map(products.map((p) => [p.id, p]))
  const out: UnavailableLine[] = []
  for (const item of items) {
    if (!item.product_id) {
      continue
    }
    const product = byId.get(item.product_id)
    const title = (item.product_title || item.title || product?.title || "This product").trim()
    const base = { line_id: item.id ?? null, product_id: item.product_id, title }
    if (item.variant_id && (!item.variant || item.variant.deleted_at)) {
      // The size was deleted (soft or hard) after the line was added: Medusa validated the variant only at add time.
      out.push({ ...base, reason: "variant_missing" })
    } else if (!product) {
      out.push({ ...base, reason: "missing" })
    } else if (product.status !== "published") {
      out.push({ ...base, reason: "not_published" })
    } else if (salesChannelId && !(product.sales_channels ?? []).some((c) => c?.id === salesChannelId)) {
      out.push({ ...base, reason: "not_in_channel" })
    }
  }
  return out
}

export function unavailableMessage(lines: UnavailableLine[]): string {
  const titles = [...new Set(lines.map((l) => l.title))]
  return `${titles.join(", ")} ${titles.length > 1 ? "are" : "is"} no longer available. Please remove ${titles.length > 1 ? "them" : "it"} from your cart.`
}

class ReadError extends Error {
  constructor(message: string, readonly sessions: Sessions) {
    super(message)
  }
}

async function load(container: Resolver, cartId: string): Promise<{ cart: CartRow; products: ProductRow[] } | null> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query
  let cart: CartRow | undefined
  try {
    cart = (
      await query.graph({
        entity: "cart",
        fields: [
          "id",
          "sales_channel_id",
          "completed_at",
          "payment_collection.payment_sessions.*",
          "items.id",
          "items.title",
          "items.product_title",
          "items.product_id",
          "items.variant_id",
          "items.variant.id",
          "items.variant.deleted_at",
        ],
        filters: { id: cartId },
      })
    ).data[0] as CartRow | undefined
  } catch (error) {
    throw new ReadError((error as Error).message, null)
  }
  if (!cart) {
    return null
  }
  const ids = [...new Set((cart.items ?? []).map((i) => i.product_id).filter((id): id is string => !!id))]
  if (!ids.length) {
    return { cart, products: [] }
  }
  try {
    const { data } = await query.graph({ entity: "product", fields: ["id", "status", "title", "sales_channels.id"], filters: { id: ids } })
    return { cart, products: data as ProductRow[] }
  } catch (error) {
    throw new ReadError((error as Error).message, cart.payment_collection?.payment_sessions ?? [])
  }
}

/**
 * phase "before-payment": nothing is paid; an unavailable line or a failed read refuses. Once money has moved, does nothing.
 * phase "completion": same refusals while nothing is paid. A cart holding money is placed and staff are alerted once
 * (log `PAID CART HOLDS AN UNAVAILABLE PRODUCT`, event kind `paid_cart_unavailable_product`). A completed cart returns at once.
 */
export async function assertCartLinesStillSold(
  container: Resolver,
  cart: { id: string; completed_at?: unknown; payment_collection?: { payment_sessions?: Sessions } | null },
  options: { phase: "before-payment" | "completion" }
): Promise<void> {
  if (cart.completed_at) {
    return
  }
  const completion = options.phase === "completion"
  const held = (sessions: Sessions) => (completion ? holdsMoneyAtCompletion(sessions as never) : cartMoneyHasMoved(sessions as never))
  const callerSessions = cart.payment_collection?.payment_sessions
  if (!completion && callerSessions && held(callerSessions)) {
    return
  }
  let loaded: { cart: CartRow; products: ProductRow[] } | null = null
  let failure: ReadError | null = null
  try {
    loaded = await load(container, cart.id)
  } catch (error) {
    failure = error instanceof ReadError ? error : new ReadError((error as Error).message, null)
  }
  if (loaded?.cart.completed_at) {
    return
  }
  const sessions = callerSessions ?? loaded?.cart.payment_collection?.payment_sessions ?? failure?.sessions ?? null
  const moneyHeld = !!sessions && held(sessions)
  if (moneyHeld && !completion) {
    return
  }
  if (failure) {
    if (moneyHeld) {
      warnLine(container, `[line-availability] could not read lines after money moved on cart ${cart.id}; order completed unchecked: ${failure.message}`)
      return
    }
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, READ_FAILED_MESSAGE, "shopper_refusal")
  }
  if (!loaded) {
    return
  }
  const gone = unavailableLines(loaded.cart.items ?? [], loaded.products, loaded.cart.sales_channel_id)
  if (!gone.length) {
    return
  }
  if (!moneyHeld) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, unavailableMessage(gone), "shopper_refusal")
  }
  const names = gone.map((l) => `${l.title} (product ${l.product_id}, ${l.reason})`).join("; ")
  await alertStaff(
    container,
    {
      kind: PAID_CART_UNAVAILABLE_PRODUCT_KIND,
      cart_id: cart.id,
      order_id: null,
      reason: `The cart holds money, or is being completed with a payment, but these products are no longer sold: ${names}. Staff decide whether to fulfil or refund.`,
    },
    `PAID CART HOLDS AN UNAVAILABLE PRODUCT ${cart.id}: ${names}`,
    { once: cart.id }
  )
}
