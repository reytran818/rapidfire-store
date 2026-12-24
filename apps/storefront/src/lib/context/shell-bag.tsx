"use client"

import type { CatalogItem } from "@lib/data/catalog"
import type { BuyAgainCard } from "@lib/data/recommendations"
import { BagProvider } from "./bag-context"
import { useShell } from "./shell-context"

const NO_CARDS: BuyAgainCard[] = []

/** The bag, fed by the shell state that /api/shell delivers after hydration (the catalog HTML itself holds no bag). */
export function ShellBag({
  orderMinimum,
  upsellFeatured,
  upsellCheap,
  children,
}: {
  orderMinimum: number
  upsellFeatured: CatalogItem[]
  upsellCheap: CatalogItem[]
  children: React.ReactNode
}) {
  const shell = useShell()
  return (
    <BagProvider
      cart={shell.cart}
      ready={shell.ready}
      unverified={shell.unverified}
      orderMinimum={orderMinimum}
      upsellFeatured={upsellFeatured}
      upsellCheap={upsellCheap}
      buyAgain={shell.rails?.buyAgain.items ?? NO_CARDS}
      stock={shell.stock}
    >
      {children}
    </BagProvider>
  )
}
