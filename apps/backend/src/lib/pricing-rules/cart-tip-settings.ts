import { z } from "@medusajs/framework/zod"

// Staff settings of the cart tip, kept apart from cart-tip.ts so the deals module imports no pricing code.

const handle = z.string().min(1).max(120).regex(/^[A-Za-z0-9][A-Za-z0-9_:\-/.]*$/)

export const cartTipSettings = z.object({
  enabled: z.boolean(),
  max_price_cents: z.number().int().min(100).max(100000),
  excluded_product_handles: z.array(handle).max(100),
  excluded_category_handles: z.array(handle).max(100),
}).strict()

export type CartTipSettings = z.infer<typeof cartTipSettings>

export const DEFAULT_CART_TIP: CartTipSettings = {
  enabled: true,
  max_price_cents: 2500,
  excluded_product_handles: [],
  excluded_category_handles: [],
}

/** The ONLY categories a tip may come from: handles known to carry no California purchase limit (the store's real
 * handles: accessories and the apparel ones). An unknown or new category is never suggested, and a product that is
 * also in any other category is never suggested. Staff can narrow this list in Deals & fees, never widen it
 * (owner question 95). */
export const TIP_CATEGORY_ALLOW_LIST: readonly string[] = ["accessories", "apparel", "merch", "pants", "shirts", "sweatshirts"]

