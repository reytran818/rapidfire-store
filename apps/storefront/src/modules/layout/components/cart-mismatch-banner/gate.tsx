"use client"

import { useShell } from "@lib/context/shell-context"
import dynamic from "next/dynamic"

// Almost nobody ever sees this banner (a signed-in customer whose bag did not transfer to the account), so its code is
// fetched only when the shell reports that case, not with every page.
const CartMismatchBanner = dynamic(() => import("./index"), { ssr: false })

export default function CartMismatchGate() {
  const { signedIn, cart } = useShell()
  return signedIn && cart && !cart.customer_id ? <CartMismatchBanner /> : null
}
