import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { PriorOrder, isFirstOrder, normaliseBuyerEmail } from "./first-order"

type Db = {
  raw(sql: string, bindings: unknown[]): Promise<{ rows: Array<PriorOrder> }>
}

// Normalises an order's stored email the same way normaliseBuyerEmail does (lower case, "+tag" removed,
// Gmail dots removed, googlemail.com = gmail.com), so a guest cannot start over with a variant of the address.
const NORMALISED_ORDER_EMAIL = `(case
  when lower(split_part(o.email, '@', 2)) in ('gmail.com', 'googlemail.com')
    then replace(regexp_replace(lower(split_part(o.email, '@', 1)), '\\+.*$', ''), '.', '') || '@gmail.com'
  else regexp_replace(lower(split_part(o.email, '@', 1)), '\\+.*$', '') || '@' || lower(split_part(o.email, '@', 2))
end)`

/**
 * True when the buyer has no non-cancelled order, by customer id or by normalised email.
 * A cart with neither (no email yet) counts as first: the guard re-checks at completion.
 */
export async function isFirstOrderForBuyer(
  container: Pick<MedusaContainer, "resolve">,
  buyer: { customerId?: string | null; email?: string | null }
): Promise<boolean> {
  const email = normaliseBuyerEmail(buyer.email)
  const customerId = buyer.customerId ?? null
  if (!email && !customerId) {
    return true
  }
  const db = container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as unknown as Db
  const { rows } = await db.raw(
    `select o.id, o.status, o.customer_id, o.email
       from "order" o
      where o.deleted_at is null
        and o.status not in ('canceled', 'draft')
        and o.is_draft_order is not true
        and (
          (?::text is not null and o.customer_id = ?::text)
          or (?::text is not null and ${NORMALISED_ORDER_EMAIL} = ?::text)
        )
      limit 20`,
    [customerId, customerId, email, email]
  )
  return isFirstOrder({ customerId, email, orders: rows })
}
