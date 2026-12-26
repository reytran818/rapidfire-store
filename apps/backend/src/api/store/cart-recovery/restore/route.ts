import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { addToCartWorkflow, createCartWorkflow } from "@medusajs/core-flows"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { parseBody } from "../../../../lib/email/http"
import { lifecycleService } from "../../../../lib/email/preferences"
import { resolveTokenSecret, verifyToken } from "../../../../lib/email/tokens"
import { type RestoreDeps, restoreIntoNewCart } from "../../../../lib/lifecycle/cart-restore"
import { paidAtMainStore } from "../../../../lib/octopay/hand-over"

const Body = z.object({ token: z.string().max(600) }).strict()

const STATUS = { invalid: 400, completed: 410, empty: 410, sign_in: 403 } as const

/**
 * POST /store/cart-recovery/restore { token }: the link in an abandoned-cart reminder.
 * The signed token is bound to one cart id and expires after 7 days; it holds no address or contents. A valid token
 * creates a NEW cart (region, sales channel and line items only: never the original cart's email, addresses, phone,
 * customer, metadata or age record, see lib/lifecycle/cart-restore.ts) and returns ITS id for the storefront's cart
 * cookie. The original cart is never handed out, so a link planted by someone else cannot expose or hijack a cart.
 * A cart that belongs to a signed-up account is restored only for that account, signed in (the token alone is not
 * enough). Unknown cart and bad token answer the same.
 */
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const body = parseBody(Body, req.body)
  res.setHeader("Cache-Control", "private, no-store")
  const checked = verifyToken(body.token, "cart", resolveTokenSecret())
  if (!checked.ok) {
    res.status(400).json({ ok: false, reason: "invalid" })
    return
  }
  const scope = req.scope
  const query = scope.resolve(ContainerRegistrationKeys.QUERY)
  const svc = lifecycleService(scope)
  const [row] = await svc.listAbandonedCarts({ cart_id: checked.payload.i }, { take: 1 })
  if ((row && row.status === "recovered") || (await paidAtMainStore(scope, checked.payload.i))) {
    res.status(410).json({ ok: false, reason: "completed" })
    return
  }

  const deps: RestoreDeps = {
    loadCart: async (id) => {
      const { data } = await query.graph({
        entity: "cart",
        fields: [
          "id",
          "completed_at",
          "region_id",
          "sales_channel_id",
          "customer_id",
          "customer.has_account",
          "items.variant_id",
          "items.quantity",
        ],
        filters: { id },
      })
      return (data[0] as never) ?? null
    },
    createCart: async (input) => {
      const { result } = await createCartWorkflow(scope).run({ input: input as never })
      return (result as { id: string }).id
    },
    addItem: async (cartId, line) => {
      try {
        await addToCartWorkflow(scope).run({ input: { cart_id: cartId, items: [line] } as never })
        return true
      } catch {
        return false
      }
    },
  }
  const out = await restoreIntoNewCart(deps, checked.payload.i, req.auth_context?.actor_id ?? null)
  if (!out.ok) {
    res.status(STATUS[out.reason]).json({ ok: false, reason: out.reason })
    return
  }
  if (row) {
    await svc.updateAbandonedCarts({ id: row.id, restored_cart_id: out.cart_id })
  }
  scope
    .resolve(ContainerRegistrationKeys.LOGGER)
    .info(`[abandoned-carts] reminder link for cart ${out.source_cart_id} opened new cart ${out.cart_id}`)
  res.json({ ok: true, cart_id: out.cart_id, item_count: out.item_count })
}
