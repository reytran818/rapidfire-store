type Basis = { basis?: string }

/**
 * Purchase wording only when every card comes from real co-purchases. The endpoint fills the rail with similar products
 * (same category, brand or tier) when there is too little order history, and those cards are not evidence that another
 * shopper bought them together.
 */
export function alsoBoughtHeading(cards: readonly Basis[]): { title: string; subtitle: string } {
  const bought = cards.length > 0 && cards.every((c) => c.basis === "co_purchase")
  return bought
    ? { title: "Customers also bought", subtitle: "What other shoppers added with this." }
    : { title: "Related products", subtitle: "More from this part of the menu." }
}
