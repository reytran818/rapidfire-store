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

export const LOOKUP_UNAVAILABLE = "We could not check that right now. Please try again."

const read = (form: FormData, name: string) => String(form.get(name) ?? "").trim()

export const readLookup = (form: FormData) => ({ order_number: read(form, "order_number"), email: read(form, "email") })

/** What is wrong with the two fields, checked in the browser before anything is sent and once more on our server. */
export function lookupErrors({ order_number, email }: ReturnType<typeof readLookup>): FieldErrors {
  const number = !order_number ? "Enter your order number." : /^#?\s*[a-z0-9][a-z0-9-]{0,31}$/i.test(order_number) ? null : "That order number does not look right. It is in your confirmation email."
  const address = emailError(email, "Enter the email address you ordered with.")
  return { ...(number ? { order_number: number } : {}), ...(address ? { email: address } : {}) }
}

const TEXT: Record<OrderStage, string> = {
  canceled: "This order was canceled.",
  past: "This order is from our previous website. If you have a question about it, contact us.",
  unpaid: "We are waiting for your payment. Your confirmation email says how to pay.",
  preparing: "We are preparing your order.",
  refunded: "We refunded your payment for this order.",
  partly_shipped: "Part of your order is on its way. We are preparing the rest.",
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
    text: untracked ? `${TEXT[stage]} There is no tracking link for it.` : TEXT[stage],
    steps: reached === undefined ? [] : STEPS.map((label, index) => [label, index <= reached]),
  }
}
