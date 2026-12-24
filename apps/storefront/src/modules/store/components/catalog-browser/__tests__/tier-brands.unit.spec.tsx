/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot } from "react-dom/client"
import TierSections from "../tier-sections"
import type { CatalogCategory } from "@lib/data/catalog"
import type { TierView } from "@lib/util/catalog-page"

jest.mock("@modules/products/components/menu-section", () => function MenuSection() { return <div data-testid="product-rail" /> })

it("keeps the opening brand choices short and reveals every remaining brand through More", () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const brands = Array.from({ length: 12 }, (_, i) => ({ slug: `brand-${i}`, name: `Brand ${i}` }))
  const category = { name: "Flower", tiers: [] } as unknown as CatalogCategory
  const view = { brands, subcategories: [], feelings: [], tiers: [], visibleTiers: [], orphans: { count: 0, items: [] } } as unknown as TierView
  const pick = jest.fn()
  const host = document.createElement("div")
  document.body.appendChild(host)
  const root = createRoot(host)
  try {
    act(() => root.render(<TierSections category={category} view={view} onPick={pick} tierDescriptions={{}} />))
    const chips = () => host.querySelectorAll('button[data-testid^="chip-brand-"]')
    expect(chips()).toHaveLength(2)
    const more = host.querySelector<HTMLButtonElement>('button[aria-expanded]')!
    expect(more.textContent).toBe("+10 more")
    act(() => more.click())
    expect(chips()).toHaveLength(12)
    act(() => (chips()[11] as HTMLButtonElement).click())
    expect(pick).toHaveBeenCalledWith({ brand: ["brand-11"] })
    act(() => more.click())
    expect(chips()).toHaveLength(2)
  } finally {
    act(() => root.unmount())
    host.remove()
  }
})
