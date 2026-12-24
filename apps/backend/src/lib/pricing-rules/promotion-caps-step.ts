import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { amountToCents, centsToAmount } from "./money"
import { AdjustmentRow, planPromotionCaps } from "./promotion-caps"
import { loadDealsFeesSettings } from "./settings-store"

type FullAdjustment = AdjustmentRow & {
  promotion_id?: string | null
  description?: string | null
  provider_id?: string | null
  is_tax_inclusive?: boolean | null
}

type AdjustmentApi = {
  upsertLineItemAdjustments(data: unknown): Promise<unknown>
  deleteLineItemAdjustments(ids: string[]): Promise<void>
}

/**
 * Applies the maximum discount of capped percentage promotions (FIRE20: $100) to the line item
 * adjustments Medusa computed for the cart. Idempotent. Returns the codes it reduced.
 */
export async function applyPromotionCaps(container: MedusaContainer, cartId: string): Promise<string[]> {
  const settings = await loadDealsFeesSettings(container)
  if (!settings.promotion_caps_enabled || !settings.promotion_caps.length) {
    return []
  }
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as {
    graph(args: Record<string, unknown>): Promise<{ data: Array<{ items?: Array<{ id: string; adjustments?: FullAdjustment[] }> }> }>
  }
  const { data } = await query.graph({
    entity: "cart",
    fields: [
      "id",
      "items.id",
      "items.adjustments.id",
      "items.adjustments.item_id",
      "items.adjustments.code",
      "items.adjustments.amount",
      "items.adjustments.promotion_id",
      "items.adjustments.description",
      "items.adjustments.provider_id",
      "items.adjustments.is_tax_inclusive",
    ],
    filters: { id: cartId },
  })
  const rows: FullAdjustment[] = (data[0]?.items ?? []).flatMap((item) =>
    (item.adjustments ?? []).map((a) => ({ ...a, item_id: a.item_id ?? item.id }))
  )
  const plan = planPromotionCaps(rows, settings.promotion_caps, amountToCents)
  if (!plan.changes.length) {
    return []
  }
  const api = container.resolve(Modules.CART) as unknown as AdjustmentApi
  const byId = new Map(rows.map((r) => [r.id, r]))
  const remove: string[] = []
  const upsert: Array<Record<string, unknown>> = []
  for (const change of plan.changes) {
    if (change.cents <= 0) {
      remove.push(change.id)
      continue
    }
    const row = byId.get(change.id)
    upsert.push({
      id: change.id,
      item_id: change.item_id,
      code: change.code,
      amount: centsToAmount(change.cents),
      promotion_id: row?.promotion_id ?? undefined,
      description: row?.description ?? undefined,
      provider_id: row?.provider_id ?? undefined,
      is_tax_inclusive: row?.is_tax_inclusive ?? undefined,
    })
  }
  if (upsert.length) {
    await api.upsertLineItemAdjustments(upsert)
  }
  if (remove.length) {
    await api.deleteLineItemAdjustments(remove)
  }
  return plan.summary.map((s) => s.code)
}
