import type { HttpTypes } from "@medusajs/types"
import { usStateCode } from "./address"
import type { CheckoutFields } from "./checkout-fields"
import compareAddresses from "./compare-addresses"

type Details = Required<Pick<HttpTypes.StoreUpdateCart, "email" | "shipping_address" | "billing_address">>

/** The address of the form, the way the cart keeps it. */
function addressOf(fields: CheckoutFields, prefix: string) {
  const read = (part: string) => fields[`${prefix}.${part}`] ?? ""
  const province = read("province")
  const us = read("country_code") === "us"
  return {
    first_name: read("first_name"),
    last_name: read("last_name"),
    address_1: read("address_1"),
    address_2: read("address_2"),
    company: read("company"),
    // The number keyboard of an iPhone has no hyphen, and delivery windows and the visitor map read the longer code only with one.
    postal_code: us ? read("postal_code").replace(/^(\d{5})(\d{4})$/, "$1-$2") : read("postal_code"),
    city: read("city"),
    country_code: read("country_code"),
    // One spelling for a US state, whatever a browser filled in.
    province: (us && usStateCode(province)) || province,
    phone: read("phone"),
  }
}

/** The contact and the addresses to write, or null when the cart holds them already. */
export function changedDetails(cart: HttpTypes.StoreCart, fields: CheckoutFields): Details | null {
  const shipping_address = addressOf(fields, "shipping_address")
  const billing_address = fields.same_as_billing ? shipping_address : addressOf(fields, "billing_address")
  const held =
    cart.email?.toLowerCase() === fields.email.toLowerCase() &&
    !!cart.shipping_address &&
    !!cart.billing_address &&
    compareAddresses(cart.shipping_address, shipping_address) &&
    compareAddresses(cart.billing_address, billing_address)
  return held ? null : { email: fields.email, shipping_address, billing_address }
}

/** The delivery option the cart holds. */
export const deliveryOptionOf = (cart: HttpTypes.StoreCart): string | undefined =>
  cart.shipping_methods?.at(-1)?.shipping_option_id ?? undefined
