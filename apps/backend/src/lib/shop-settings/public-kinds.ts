// Pure: which parts of the shop a saved setting reaches. What staff changed decides what the shop refreshes, so a change to
// an alert list or an email's wording refreshes nothing, and a change of contact details does not sweep the catalog.
// The kinds are plain words the storefront knows (apps/storefront/src/lib/revalidation/catalog.ts): nothing else may be asked for.

export const PUBLIC_KINDS = ["contact", "new_window", "dashboard", "order_minimum", "rewards"] as const
export type PublicKind = (typeof PUBLIC_KINDS)[number]

/** Which parts of the shop a saved key reaches. A key that is not public (an alert list, email wording ...) reaches none. */
export function publicKindsOf(keys: readonly string[]): PublicKind[] {
  const kinds = new Set<PublicKind>()
  for (const key of keys) {
    if (key.startsWith("business.contact_")) kinds.add("contact")
    else if (key === "orders.new_product_days") kinds.add("new_window")
    else if (key === "dashboard.blocks" || key === "dashboard.hidden") kinds.add("dashboard")
    else if (key === "orders.minimum_order") kinds.add("order_minimum")
    // Not a shop setting: the Rewards page saves it, and the Help page shows its rewards answer by it.
    else if (key === "rewards.on") kinds.add("rewards")
  }
  return PUBLIC_KINDS.filter((k) => kinds.has(k))
}
