import { emailError, type FieldErrors } from "./checkout-fields"

/** What `POST /store/order-lookup` answers (backend api/store/order-lookup/lookup.ts). */
type OrderStage = "canceled" | "past" | "unpaid" | "preparing" | "refunded" | "partly_shipped" | "shipped" | "delivered"
export type FoundOrder = {
  number: string
  placed_at: string
  stage: OrderStage
  tracking: { number: string | null; url: string; carrier: string | null }[]
}

export type LookupState = { order: FoundOrder } | { errors: FieldErrors } | { error: string } | null

export const LOOKUP_UNAVAILABLE = "We couldn’t load your order. Select Check status to try again."

const read = (form: FormData, name: string) => String(form.get(name) ?? "").trim()

export const readLookup = (form: FormData) => ({ order_number: read(form, "order_number"), email: read(form, "email") })

/** What is wrong with the two fields, checked in the browser before anything is sent and once more on our server. */
export function lookupErrors({ order_number, email }: ReturnType<typeof readLookup>): FieldErrors {
  const number = !order_number ? "Enter your order number." : /^#?\s*[a-z0-9][a-z0-9-]{0,31}$/i.test(order_number) ? null : "Check the order number against your confirmation."
  const address = emailError(email, "Enter the email address you ordered with.")
  return { ...(number ? { order_number: number } : {}), ...(address ? { email: address } : {}) }
}

const TEXT: Record<OrderStage, string> = {
  canceled: "This order was canceled.",
  past: "This order came from our old site. For questions, select Get help.",
  unpaid: "Waiting for payment. Already paid? Don’t pay again. Otherwise, check your order email for payment instructions.",
  preparing: "We are preparing your order.",
  refunded: "We refunded your payment for this order.",
  partly_shipped: "Part of your order has shipped.",
  shipped: "Your order is on its way.",
  delivered: "Your order was delivered.",
}
const STEPS = ["Placed", "Paid", "Shipped", "Delivered"]
/** The last step behind an order. One that was canceled or refunded, or that the previous shop delivered, is not on this way. */
const REACHED: Partial<Record<OrderStage, number>> = { unpaid: 0, preparing: 1, partly_shipped: 1, shipped: 2, delivered: 3 }

export function stageView({ stage, tracking }: Pick<FoundOrder, "stage" | "tracking">): { text: string; steps: Array<[label: string, done: boolean]> } {
  const reached = REACHED[stage]
  const untracked = stage === "shipped" && !tracking.length
  return {
    text: untracked ? `${TEXT[stage]} No tracking link available.` : TEXT[stage],
    steps: reached === undefined ? [] : STEPS.map((label, index) => [label, index <= reached]),
  }
}
