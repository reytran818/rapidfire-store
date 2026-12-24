import { getCacheTag } from "@lib/data/cookies"
import { createOctoPayRouteHandlers } from "@octopay/medusa-storefront/next"
import { revalidateTag } from "next/cache"

// Same-origin proxy for the OctoSwitch kit: the customer's HttpOnly JWT cookie
// never reaches browser code, this route forwards it to the Medusa backend.
export const { GET, POST } = createOctoPayRouteHandlers({
  backendUrl: process.env.NEXT_PUBLIC_MEDUSA_BACKEND_URL!,
  publishableKey: process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY!,
  // The order exists now: drop the cached cart and refresh the order lists.
  onOrderPlaced: async () => {
    revalidateTag(await getCacheTag("carts"))
    revalidateTag(await getCacheTag("orders"))
  },
})
