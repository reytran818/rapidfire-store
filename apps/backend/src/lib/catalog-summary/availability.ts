type Query = { graph(args: Record<string, unknown>, options?: Record<string, unknown>): Promise<{ data: unknown[] }> }
type InventoryLink = {
  variant_id: string
  required_quantity: number
  inventory?: { location_levels?: { location_id: string; available_quantity?: number | null }[] } | null
}

/** Match the Deals capacity rule: each kit component must fit a whole line at one channel location. */
export async function getWholeLineAvailability(
  query: Query,
  input: { variant_ids: string[]; sales_channel_id: string }
): Promise<Record<string, { availability: number | null }>> {
  const ids = [...new Set(input.variant_ids)]
  const result: Record<string, { availability: number | null }> = Object.fromEntries(ids.map(id => [id, { availability: null }]))
  if (!ids.length || !input.sales_channel_id) return result
  const { data: locations } = await query.graph({
    entity: "sales_channel_locations", fields: ["stock_location_id"],
    filters: { sales_channel_id: input.sales_channel_id },
  }, { cache: { tags: ["LinkSalesChannelStockLocation:list:*"] } })
  const locationIds = new Set((locations as { stock_location_id: string }[]).map(row => row.stock_location_id))
  for (let at = 0; at < ids.length; at += 500) {
    const chunk = ids.slice(at, at + 500)
    const { data } = await query.graph({
      entity: "product_variant_inventory_items",
      // Keep stored quantities: the installed inventory initialization hook computes available_quantity from them.
      fields: ["variant_id", "required_quantity", "inventory.*", "inventory.location_levels.*"],
      filters: { variant_id: chunk },
    }, { cache: {
      tags: [...chunk.map(id => `ProductVariant:${id}`), "LinkProductVariantInventoryItem:list:*", "ReservationItem:list:*"],
      computeAutomaticTags: true,
    } })
    for (const link of data as InventoryLink[]) {
      if (!chunk.includes(link.variant_id)) continue
      const required = Number(link.required_quantity)
      let capacity = 0
      if (Number.isFinite(required) && required > 0) {
        for (const level of link.inventory?.location_levels ?? []) {
          const quantity = level.available_quantity == null ? NaN : Number(level.available_quantity)
          if (locationIds.has(level.location_id) && Number.isFinite(quantity)) {
            capacity = Math.max(capacity, Math.floor(quantity / required))
          }
        }
      }
      const previous = result[link.variant_id].availability
      result[link.variant_id].availability = previous === null ? capacity : Math.min(previous, capacity)
    }
  }
  return result
}
