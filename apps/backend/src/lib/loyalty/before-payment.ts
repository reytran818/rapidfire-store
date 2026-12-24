import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { assertStoreCreditValid } from "./guard"

type Query = { graph(args: Record<string, unknown>): Promise<{ data: Array<{ cart?: { id?: string }; payment_collection?: { cart?: { id?: string } } }> }> }

function beforePayment(resolveCart: (req: MedusaRequest, query: Query) => Promise<string | null>) {
  return async function creditBeforePayment(req: MedusaRequest, _res: MedusaResponse, next: MedusaNextFunction) {
    try {
      const query = req.scope.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query
      const cartId = await resolveCart(req, query)
      if (cartId) await assertStoreCreditValid(req.scope, cartId)
      return next()
    } catch (error) {
      return next(error)
    }
  }
}

export const guardCreditNewSession = beforePayment(async (req, query) => {
  const { data } = await query.graph({ entity: "payment_collection", fields: ["cart.id"], filters: { id: req.params.id } })
  return data[0]?.cart?.id ?? null
})

export const guardCreditRequote = beforePayment(async (req, query) => {
  const { data } = await query.graph({ entity: "payment_session", fields: ["payment_collection.cart.id"], filters: { id: req.params.id } })
  return data[0]?.payment_collection?.cart?.id ?? null
})

export const guardCreditCardStart = beforePayment(async (req) => {
  const id = (req.body as { cart_id?: unknown } | undefined)?.cart_id
  return typeof id === "string" ? id : null
})
