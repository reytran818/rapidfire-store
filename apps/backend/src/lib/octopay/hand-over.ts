import { MedusaError } from "@medusajs/framework/utils"
import { isCashAppProviderId } from "../../modules/cashapp-payment/lib/session"
import { warnLine } from "../inventory/pool-stock-alert"
import { cartMoneyHeldAtCompletion } from "../pricing-rules/guard"

// A cart that went to the main store (forward-guard.ts) stays a cart here, and its payment page there stays open for two hours. So it could be paid
// there and ordered or paid here as well. Before an order or another payment of this store, this file refuses a cart that was paid there and has the main store
// close every page of the cart that may still be open. Only the answer "closed" counts: the time that passed, an error and "unknown" prove nothing
// (README of the plugin, closeMainTransfer). A paid cart is an order there and stays without one here, so "Buy again", the link of a reminder and a deal leave
// it alone. Ordinary items still go into it: asking the main store before each of them would cost every shopper time. The storefront moves them to a new cart.

export const ORDERED_ALREADY = "This cart was ordered already. Check your email for the order."
export const STILL_OPEN = "A payment for this cart is still being finished. Wait a few minutes, then try again."

type Resolver = { resolve(key: string): unknown }
type HandOver = { id: string; state?: string; facts?: { transfer_id?: unknown } | null }
type Bridge = {
  options?: { role?: string }
  findRecord(namespace: string, key: string): Promise<unknown>
  records(namespace: string, where: { cartId: string }): Promise<HandOver[]>
  transition(id: string, from: string[], to: string): Promise<unknown>
  prepareRecord(namespace: string, key: string, facts: Record<string, unknown>, state: string): Promise<unknown>
}

/** What the plugin has written down about this cart: null for a cart that never left, and always while this store is no sub-store. */
async function handOverOf(container: Resolver, cartId: string): Promise<{ bridge: Bridge; paid: boolean; open: HandOver[] } | null> {
  let bridge: Bridge | undefined
  try {
    bridge = container.resolve("octocartBridge") as Bridge | undefined
  } catch {
    // The plugin is off.
  }
  if (bridge?.options?.role !== "sub-brand") return null
  const [paid, all] = await Promise.all([bridge.findRecord("forward_checkout_paid", cartId), bridge.records("forward_checkout", { cartId })])
  const open = all.filter(({ state }) => state === "quoted" || state === "sent")
  return paid || open.length ? { bridge, paid: !!paid, open } : null
}

/** Whether this cart is paid at the main store, or was on its way there when it was last heard of. Asks nobody. */
export const wentToMainStore = async (container: Resolver, cartId: string): Promise<boolean> => (await handOverOf(container, cartId)) !== null

/** Whether this cart was paid at the main store. It is an order there, so nobody may go on filling it here. Asks nobody. */
export const paidAtMainStore = async (container: Resolver, cartId: string): Promise<boolean> => !!(await handOverOf(container, cartId))?.paid

/** Makes sure that the main store takes no payment for this cart any more, or refuses. */
export async function endHandOver(container: Resolver, cartId: string): Promise<void> {
  const refuse = (message: string): never => {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, message, "shopper_refusal")
  }
  const handOver = await handOverOf(container, cartId)
  if (!handOver) return
  if (handOver.paid) refuse(ORDERED_ALREADY)
  const { closeMainTransfer } = await import("@octopay/medusa")
  for (const { id, facts } of handOver.open) {
    const answer: { state: string; reason?: string } = await closeMainTransfer(handOver.bridge as never, String(facts?.transfer_id)).catch((error) => ({
      state: "no answer",
      reason: (error as { code?: string }).code,
    }))
    if (answer.state === "placed") {
      // The plugin writes the same once it is asked how the cart stands. Until then nobody here would know.
      await handOver.bridge.prepareRecord("forward_checkout_paid", cartId, { cart_id: cartId, transfer_id: facts?.transfer_id }, "placed").catch(() => undefined)
      refuse(ORDERED_ALREADY)
    }
    if (answer.state !== "closed") {
      // For staff, when somebody says that they cannot order.
      warnLine(container as never, `CART WAITS FOR THE MAIN STORE ${cartId}: ${[answer.state, answer.reason].filter(Boolean).join(", ")}`)
      refuse(STILL_OPEN)
    }
    // The plugin writes the same after closing a page. When this fails, the next look at the cart asks the main store once more. The plugin also releases
    // what a quote provider holds for the page; this store has none.
    await handOver.bridge.transition(id, ["quoted", "sent"], "closed").catch(() => undefined)
  }
}

type CartAtCompletion = { id: string; completed_at?: unknown; payment_collection?: { payment_sessions?: Parameters<typeof cartMoneyHeldAtCompletion>[0] } | null }

/** The same at completion. Money that has moved here is never refused, so that order is made and the log names the cart. Cash App has only been promised by then. */
export async function assertHandOverEnded(container: Resolver, cart: CartAtCompletion): Promise<void> {
  if (cart.completed_at) return
  try {
    await endHandOver(container, cart.id)
  } catch (error) {
    const sessions = cart.payment_collection?.payment_sessions?.filter((session) => !isCashAppProviderId(session?.provider_id))
    if (!cartMoneyHeldAtCompletion(sessions)) throw error
    warnLine(container as never, `PAID CART IS ALSO AT THE MAIN STORE ${cart.id}: ${(error as Error).message}`)
  }
}
