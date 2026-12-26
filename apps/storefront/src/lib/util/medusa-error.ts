import { ShopperMessage } from "./action-result"

type MedusaError = {
  response?: {
    data: { message?: string } | string
    status: number
    headers: unknown
  }
  request?: unknown
  message?: string
  config?: { url: string; baseURL: string }
}

// Medusa's own inventory refusals (core-flows confirm-inventory, the inventory module's reservation checks) are not
// shopper wording and the module's texts name internal item and location ids. Same status, the store's plain wording,
// no numbers and no scarcity claim (the shared-pool guard's style).
export const OVER_STOCK_MESSAGE =
  "Your cart asks for more of an item than we have. Please lower a quantity or remove one, and try again."
const MEDUSA_STOCK_TEXT = [
  /^Some variant does not have the required inventory\.?$/i,
  /^Not enough stock available for item \S+ at location \S+\.?$/i,
  /^Item \S+ is not stocked at location \S+/i,
]
/** Medusa's answer (core-flows validate-cart-shipping-options) when the option is not offered for the cart's address. */
const DELIVERY_NOT_OFFERED = "This delivery method is not available for your address. Please choose another one."
const shopperText = (text: string) => {
  if (MEDUSA_STOCK_TEXT.some((pattern) => pattern.test(text.trim()))) return OVER_STOCK_MESSAGE
  return /^Shipping Options are invalid for cart\.?$/i.test(text.trim()) ? DELIVERY_NOT_OFFERED : text
}

export default function medusaError(error: unknown): never {
  const err = error as MedusaError

  // @medusajs/js-sdk throws FetchError (status + the server's message), not an
  // axios-style error with a `response`.
  if (
    error instanceof Error &&
    typeof (error as { status?: unknown }).status === "number"
  ) {
    const message = error.message || "Request failed"
    const text = message.charAt(0).toUpperCase() + message.slice(1)
    const status = (error as unknown as { status: number }).status
    // A refusal (status below 500) carries the server's message for the shopper; a 5xx does not. Both keep the HTTP
    // status, so a caller can tell a definite refusal from an answer that may hide a committed change.
    if (status < 500) throw Object.assign(new ShopperMessage(shopperText(text)), { status })
    throw Object.assign(new Error(text), { status })
  }

  if (err.response) {
    const u = new URL(err.config?.url ?? "", err.config?.baseURL ?? "")
    console.error("Resource:", u.toString())
    console.error("Response data:", err.response.data)
    console.error("Status code:", err.response.status)
    console.error("Headers:", err.response.headers)

    const data = err.response.data
    const message =
      typeof data === "object" && data !== null
        ? data.message || String(data)
        : data

    const text = message.charAt(0).toUpperCase() + message.slice(1) + "."
    if (err.response.status < 500) throw Object.assign(new ShopperMessage(shopperText(text)), { status: err.response.status })
    throw Object.assign(new Error(text), { status: err.response.status })
  } else if (err.request) {
    throw new Error("No response received: " + String(err.request))
  } else {
    throw new Error("Error setting up the request: " + err.message)
  }
}
