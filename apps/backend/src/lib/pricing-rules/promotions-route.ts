import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { updateCartWorkflow } from "@medusajs/medusa/core-flows"
import { refetchCart } from "@medusajs/medusa/api/store/carts/helpers"
import { defaultStoreCartFields } from "@medusajs/medusa/api/store/carts/query-config"

// The core POST/DELETE /store/carts/:id/promotions runs updateCartPromotionsWorkflow on its own: it never goes through
// refreshCartItemsWorkflow, so the cart-settle list (src/lib/cart-settle.ts) does not run. A percentage code would then
// skip its cap, and the payment-method line (a % of the discounted items) would stay at its old amount until completion
// refused it. This replaces the route: same request and response shape, but it goes through updateCartWorkflow
// ({ promo_codes }), which refreshes the cart, runs the settle hook and refreshes the payment collection.
// (The storefront never calls this route: it applies codes through the cart update, which takes the same path.)

const Body = z.object({ promo_codes: z.array(z.string().min(1).max(100)).max(20) })

export async function settledCartPromotions(req: MedusaRequest, res: MedusaResponse, next: MedusaNextFunction) {
  try {
    const parsed = Body.safeParse(req.body ?? {})
    if (!parsed.success) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "promo_codes must be a list of codes")
    }
    const cartId = req.params.id
    const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as unknown as {
      graph(args: Record<string, unknown>): Promise<{ data: Array<{ id: string; completed_at?: unknown; promotions?: Array<{ code?: string | null } | null> }> }>
    }
    const { data } = await query.graph({ entity: "cart", fields: ["id", "completed_at", "promotions.code"], filters: { id: cartId } })
    const cart = data[0]
    if (!cart) {
      throw new MedusaError(MedusaError.Types.NOT_FOUND, `Cart with id '${cartId}' not found`)
    }
    if (cart.completed_at) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This cart is already completed", "shopper_refusal")
    }
    const existing = (cart.promotions ?? []).map((p) => p?.code).filter((c): c is string => !!c)
    const asked = new Set(parsed.data.promo_codes)
    const codes =
      req.method === "DELETE"
        ? existing.filter((c) => !asked.has(c))
        : Array.from(new Set([...existing, ...parsed.data.promo_codes]))
    await updateCartWorkflow(req.scope).run({ input: { id: cartId, promo_codes: codes } })
    const fields = (req as unknown as { queryConfig?: { fields?: string[] } }).queryConfig?.fields ?? [...defaultStoreCartFields]
    res.status(200).json({ cart: await refetchCart(cartId, req.scope, fields) })
  } catch (error) {
    next(error)
  }
}
