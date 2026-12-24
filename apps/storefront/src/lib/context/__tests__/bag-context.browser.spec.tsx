import React from "react"
import { createRoot } from "react-dom/client"
import { BagProvider, useBag } from "../bag-context"
import { writeBagSnapshot } from "../../bag/snapshot"
import MobileCheckoutBar from "@modules/bag/components/mobile-checkout-bar"
import type { HttpTypes } from "@medusajs/types"

// Browser regression harness using the real provider, React effects, localStorage and checkout bar.
// Only external navigation, server actions and decorative components are replaced by the harness bundler.
const hooks = window as unknown as {
  bag: ReturnType<typeof useBag>
  releaseQuantity: () => void
  runBagRegressions: () => Promise<string[]>
}
const root = createRoot(document.getElementById("root")!)
function Probe() {
  hooks.bag = useBag()
  return <MobileCheckoutBar />
}
const cart = (quantity: number, updated_at: string, total = quantity * 20) => ({
  id: "cart_test", currency_code: "usd", total, updated_at,
  items: [{ id: "item_test", variant_id: "variant_test", title: "Test item", product_title: "Test item", unit_price: 20, quantity }],
}) as HttpTypes.StoreCart
const render = (value: HttpTypes.StoreCart) => root.render(
  <BagProvider cart={value} orderMinimum={0} upsellCheap={[]} upsellFeatured={[]}>
    <Probe />
  </BagProvider>
)
const waitFor = async (test: () => boolean) => {
  for (let i = 0; i < 100; i++) {
    if (test()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error("Browser assertion timed out")
}
const check = (ok: boolean, message: string) => { if (!ok) throw new Error(message) }
const amount = () => document.querySelector('[data-testid="mobile-checkout-total"]')?.textContent ?? null

hooks.runBagRegressions = async () => {
  const results: string[] = []
  localStorage.clear()
  writeBagSnapshot(cart(2, "2026-10-11T12:01:00Z"))
  render(cart(1, "2026-10-11T12:00:00Z"))
  await waitFor(() => hooks.bag?.count === 2)
  check(hooks.bag.totalsSettled === false, "Restored quantities must leave totals unsettled")
  check(amount() === null, "Old server total must be hidden beside restored quantities")
  results.push("restored snapshot hides old total")
  render(cart(2, "2026-10-11T12:01:00Z", 30))
  await waitFor(() => hooks.bag?.totalsSettled === true)
  check(amount()?.includes("30.00") === true, "Settled total must use cart.total, including credit")
  results.push("settled server total includes credit")
  const saving = hooks.bag.setQuantity("variant_test", 3)
  await waitFor(() => hooks.bag.busy)
  check(amount() === null, "An optimistic quantity must hide the old total")
  hooks.releaseQuantity()
  await saving
  await waitFor(() => !hooks.bag.busy)
  check(hooks.bag.totalsSettled === false, "Request completion is not cart reconciliation")
  check(amount() === null, "Total remains hidden after saving until props reconcile")
  await new Promise((r) => setTimeout(r, 3200))
  check(hooks.bag.totalsSettled === false, "A reconciliation timeout must not certify a stale total")
  results.push("pending quantities and timeout hide total after busy clears")
  render(cart(3, "2026-10-11T12:02:00Z", 50))
  await waitFor(() => hooks.bag?.totalsSettled === true)
  check(amount()?.includes("50.00") === true, "Reconciled server total must appear")
  results.push("reconciled quantities restore server total")
  return results
}
