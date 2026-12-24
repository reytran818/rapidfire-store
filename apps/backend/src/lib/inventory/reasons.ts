// Why a stock level changed. The ledger stores the key; the admin shows the label.

export const MOVEMENT_REASONS = {
  baseline: "Starting point",
  level_created: "Stock location added",
  level_removed: "Stock location removed",
  order_reserved: "Order placed (reserved)",
  reservation_added: "Reservation added",
  reservation_released: "Reservation released",
  order_canceled: "Order canceled (released)",
  order_fulfilled: "Order fulfilled (shipped)",
  fulfillment_canceled: "Fulfilment canceled (stock returned)",
  return_restock: "Return received",
  staff_edit: "Staff edit",
  unit_conversion: "Converted to half-grams",
  stock_removed: "Stock removed",
  converted_to_product: "Bulk made into finished units",
  restock_import: "Restock file",
  restock_rollback: "Restock file undone",
  unattributed: "Changed outside the admin",
  mixed: "Several changes at once",
} as const

export type MovementReason = keyof typeof MOVEMENT_REASONS

export const MOVEMENT_REASON_KEYS = Object.keys(MOVEMENT_REASONS) as MovementReason[]

/** Reasons that mean a person or an import changed the stocked quantity (what "touched" means for a rollback). */
export const HUMAN_STOCK_REASONS: readonly MovementReason[] = [
  "staff_edit",
  "stock_removed",
  "converted_to_product",
  "unit_conversion",
  "restock_import",
  "restock_rollback",
  "unattributed",
  "mixed",
  "level_created",
  "level_removed",
]

export type Deltas = { stocked: number; reserved: number }

/** Inventory and order facts since the previous ledger row (see ledger-store.ts). */
export type Attribution = {
  /** Reservations created since then, with the order they belong to (null = created by hand). */
  created: Array<{ order_id: string | null }>
  /** Reservations removed since then; `canceled` = their order is canceled. */
  removed: Array<{ order_id: string | null; canceled: boolean }>
  /** Existing reservations updated since then; fulfillment quantities prove a decrease. */
  updated?: Array<{ order_id: string | null; canceled: boolean }>
  /** Applied fulfillment actions, in physical inventory units at this location. */
  fulfilled?: Array<{ order_id: string | null; quantity: number }>
  /** Applied cancellation actions with a canceled native fulfillment and its physical units. */
  fulfillmentCanceled?: Array<{ order_id: string | null; quantity: number }>
  /** Confirmed return receipts with completed stock evidence, in this inventory item's units. */
  returned?: Array<{ order_id: string | null; quantity: number }>
}

export const NO_ATTRIBUTION: Attribution = { created: [], removed: [] }

export type Classified = { reason: MovementReason; order_id: string | null }

function single(ids: Array<string | null>): string | null {
  const distinct = [...new Set(ids.filter((id): id is string => !!id))]
  return distinct.length === 1 ? distinct[0] : null
}

function matchesFulfillment(
  reservations: Array<{ order_id: string | null }>,
  evidence: Array<{ order_id: string | null; quantity: number }> = [],
  quantity: number
): boolean {
  return evidence.length > 0 &&
    evidence.every((f) => f.order_id && f.quantity > 0 && reservations.some((r) => r.order_id === f.order_id)) &&
    reservations.every((r) => r.order_id && evidence.some((f) => f.order_id === r.order_id)) &&
    evidence.reduce((sum, f) => sum + f.quantity, 0) === quantity
}

/**
 * Names a change from the two deltas and the reservation facts. Used only when
 * the caller (one of our own tools, an order event handler) did not say why.
 */
export function classifyChange(deltas: Deltas, attribution: Attribution = NO_ATTRIBUTION): Classified {
  const { stocked, reserved } = deltas
  if (stocked === 0 && reserved > 0) {
    const order = single(attribution.created.map((c) => c.order_id))
    return order || attribution.created.some((c) => c.order_id)
      ? { reason: "order_reserved", order_id: order }
      : { reason: "reservation_added", order_id: null }
  }
  if (stocked === 0 && reserved < 0) {
    const order = single(attribution.removed.map((r) => r.order_id))
    if (attribution.removed.length > 0 && attribution.removed.every((r) => r.canceled)) {
      return { reason: "order_canceled", order_id: order }
    }
    return { reason: "reservation_released", order_id: order }
  }
  if (stocked < 0 && reserved < 0) {
    // A manual reservation release can coincide with a recount. Both deleted
    // and updated reservations require matching completed native fulfillment.
    const released = [...attribution.removed, ...(attribution.updated ?? [])]
    if (stocked === reserved && attribution.created.length === 0 && released.length > 0 &&
      matchesFulfillment(released, attribution.fulfilled, -stocked) &&
      released.every((r) => r.order_id && !r.canceled)) {
      return { reason: "order_fulfilled", order_id: single(released.map((r) => r.order_id)) }
    }
    return { reason: "mixed", order_id: null }
  }
  if (stocked > 0 && stocked === reserved && attribution.removed.length === 0 && attribution.created.length > 0 &&
    matchesFulfillment(attribution.created, attribution.fulfillmentCanceled, stocked)) {
    // Canceling a fulfilment puts the stock back and reserves it for the order again.
    return { reason: "fulfillment_canceled", order_id: single(attribution.created.map((c) => c.order_id)) }
  }
  if (stocked !== 0 && reserved === 0) {
    const returned = attribution.returned ?? []
    if (stocked > 0 && returned.length > 0 && returned.every((r) => r.quantity > 0) &&
      returned.reduce((sum, r) => sum + r.quantity, 0) === stocked) {
      return { reason: "return_restock", order_id: single(returned.map((r) => r.order_id)) }
    }
    return { reason: "unattributed", order_id: null }
  }
  return { reason: "mixed", order_id: null }
}
