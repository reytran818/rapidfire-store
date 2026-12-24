import React from "react"
import { createRoot } from "react-dom/client"
import StoreCreditControl from "@modules/checkout/components/store-credit"
import type { HttpTypes } from "@medusajs/types"

// Real control and effects. The browser harness replaces only the server action and navigation dependencies.
const hooks = window as unknown as {
  refreshes: number
  runCreditRegression: () => Promise<string>
}
hooks.runCreditRegression = async () => {
  hooks.refreshes = 0
  const root = createRoot(document.getElementById("root")!)
  root.render(<StoreCreditControl cart={{ id: "cart_test", total: 60, item_subtotal: 100, credit_line_total: 40 } as unknown as HttpTypes.StoreCart} />)
  await new Promise((r) => setTimeout(r, 300))
  if (hooks.refreshes !== 1) throw new Error("A repaired credit read must refresh cart totals and payment controls")
  root.unmount()
  return "repair on read refreshes the surrounding cart even while rewards are disabled"
}
