import type { HttpTypes } from "@medusajs/types"
import type { ReactNode } from "react"
import { usStateCode } from "./address"
import { isCartAgeVerified } from "./age"
import { deliveryOptionOf } from "./checkout-changes"
import { readFields, type CheckoutFields } from "./checkout-fields"
import compareAddresses from "./compare-addresses"
import type { CreditLineLike } from "./payment-pricing"
import { MAIN_STORE, isOctoPayProvider } from "./payment-provider"

/**
 * What the checkout screen opens with, worked out on the server. The browser gets this and never the cart as the backend keeps it:
 * the payment that is open on it can be a Cash App one, whose cashtag and link are only for the page of an order.
 */

/** An address by its parts, the way the form names them after `shipping_address.` and `billing_address.`. */
export type AddressValues = Record<string, string>

const PARTS = ["first_name", "last_name", "address_1", "address_2", "company", "city", "province", "postal_code", "country_code", "phone"] as const

type AddressLike = Partial<Record<(typeof PARTS)[number], string | null>> | null | undefined
export type Country = { code: string; name: string }

/** The only country is filled in, and a saved state that is none reads as not chosen, so the shopper is asked for it. */
function addressValues(address: AddressLike, countries: Country[]): AddressValues {
  const values: AddressValues = Object.fromEntries(PARTS.map((part) => [part, address?.[part] ?? ""]))
  if (!values.country_code && countries.length === 1) values.country_code = countries[0].code
  if (values.country_code === "us") values.province = usStateCode(values.province) ?? ""
  return values
}

type SavedAddress = { id: string; label: string; values: AddressValues }

/** Contact and addresses to open the form with: what the cart holds, else what the account knows. */
export function checkoutDetails(cart: HttpTypes.StoreCart, customer: HttpTypes.StoreCustomer | null) {
  const countries: Country[] = (cart.region?.countries ?? []).map((country) => ({
    code: country.iso_2 ?? "",
    name: country.display_name ?? country.iso_2 ?? "",
  }))
  const known = (customer?.addresses ?? []).filter((address) => countries.some(({ code }) => code === address.country_code))
  const saved = known.map((address): SavedAddress => ({
    id: address.id,
    label: [[address.first_name, address.last_name].filter(Boolean).join(" "), address.address_1, address.city].filter(Boolean).join(", "),
    values: addressValues(address, countries),
  }))
  // A new cart carries an address that is nothing but a country.
  const held = cart.shipping_address?.address_1 ? cart.shipping_address : null
  const shipping = addressValues(held ?? known.find((address) => address.is_default_shipping) ?? known[0] ?? cart.shipping_address, countries)
  const same = !held || !cart.billing_address || compareAddresses(held, cart.billing_address)
  return {
    email: cart.email || customer?.email || "",
    countries,
    shipping,
    billing: addressValues(same ? null : cart.billing_address, countries),
    same,
    /** An address nothing is filled in yet. */
    blank: addressValues(null, countries),
    saved,
    /** The saved address the form opens with, or "" when it is none of them. */
    savedId: saved.find(({ values }) => JSON.stringify(values) === JSON.stringify(shipping))?.id ?? "",
  }
}
export type CheckoutDetails = ReturnType<typeof checkoutDetails>

/** What the cart holds of the form, in the words of the form, so the screen saves nothing twice. */
export function heldFields(cart: HttpTypes.StoreCart): CheckoutFields {
  const named = (prefix: string, address: AddressLike) =>
    Object.fromEntries(Object.entries(addressValues(address, [])).map(([part, value]) => [`${prefix}.${part}`, value]))
  const same = !!cart.shipping_address && !!cart.billing_address && compareAddresses(cart.shipping_address, cart.billing_address)
  return readFields({
    email: cart.email ?? "",
    ...named("shipping_address", cart.shipping_address),
    same_as_billing: same ? "on" : "",
    ...(same ? {} : named("billing_address", cart.billing_address)),
    shipping_option_id: deliveryOptionOf(cart) ?? "",
    attested: isCartAgeVerified(cart) ? "on" : "",
  })
}

export type DeliveryChoice = {
  id: string
  name: string
  /** `null`: the price could not be worked out, so the option cannot be chosen. */
  amount: number | null
  /** Where the order waits, for a pickup option. */
  place: string | null
  available: boolean
}

type ShippingOption = HttpTypes.StoreCartShippingOption & {
  service_zone?: { fulfillment_set?: { type?: string; location?: { address?: AddressLike } } }
}

/** Cheapest delivery first, pickup last: it asks the shopper to come and get the order. */
export function deliveryChoices(options: HttpTypes.StoreCartShippingOption[], calculated: Record<string, number | null>): DeliveryChoice[] {
  return (options as ShippingOption[])
    .map((option) => {
      const set = option.service_zone?.fulfillment_set
      const pickup = set?.type === "pickup"
      const at = set?.location?.address
      const amount = option.price_type === "calculated" ? (calculated[option.id] ?? null) : option.amount
      return {
        id: option.id,
        name: option.name,
        amount,
        place: pickup ? [at?.address_1, at?.address_2, at?.city, at?.postal_code].filter(Boolean).join(", ") : null,
        // The goods have to be at the place itself for a pickup. On a delivery the mark means that something in the cart is sold out.
        // The press names that item. Without a delivery to choose, this page would blame the address.
        available: amount !== null && !(pickup && option.insufficient_inventory),
      }
    })
    .sort((a, b) => Number(a.place !== null) - Number(b.place !== null) || (a.amount ?? Infinity) - (b.amount ?? Infinity) || 0)
}

/** The option that is ticked: `wanted` while it is still offered, else the first one that can be had. */
export const deliveryFor = (choices: DeliveryChoice[], wanted: string | undefined): DeliveryChoice | undefined =>
  choices.find((choice) => choice.available && choice.id === wanted) ?? choices.find((choice) => choice.available)

/**
 * The payment methods in the order of the screen. Main Store is the store's main method (owner, 2026-12-25), so it comes first in
 * whatever form it is there, and the first method is the one that is ticked.
 *
 * `joined` is the answer of `mainStoreJoined`: a sub-store hands the cart to its main store and never uses a card method of its own.
 * Without an answer nobody knows which of the two this store is, so it offers neither.
 */
export function paymentMethodIds(offered: string[], joined: boolean | null | undefined): string[] {
  const own = joined === null ? offered : offered.filter((id) => !isOctoPayProvider(id))
  return [...(joined ? [MAIN_STORE] : []), ...own].sort((a, b) => Number(isOctoPayProvider(b)) - Number(isOctoPayProvider(a)))
}

export type PaymentChoice = {
  id: string
  name: string
  mark: ReactNode
  note: string | null
  /** The credit line that carries its fee or its discount, by reference. */
  line: string | null
}

/** The method of a payment that is open already was the shopper's own choice. When it is no longer offered nothing takes its place. */
export function paymentMethodFor(ids: string[], cart: HttpTypes.StoreCart): string {
  const open = cart.payment_collection?.payment_sessions?.find((s) => s.status === "pending" || s.status === "authorized")?.provider_id
  return open ?? ids[0] ?? ""
}

/**
 * What the cart holds, as one text: every size with its number. The press on "Place order" sends the one that the page was drawn
 * with, so an order is never placed for goods that another tab put in the cart since, even when the total is the same.
 */
export const cartGoods = (cart: Pick<HttpTypes.StoreCart, "items">): string => {
  const goods = new Map<string, number>()
  for (const { variant_id, quantity } of cart.items ?? []) goods.set(variant_id ?? "", (goods.get(variant_id ?? "") ?? 0) + quantity)
  return Array.from(goods).map((one) => one.join(":")).sort().join(" ")
}

export type CheckoutTotals = {
  currency_code: string
  total: number
  item_total: number
  shipping_total: number
  tax_total: number
  discount_total: number
  credit_lines: { amount: number; reference: string | null; metadata: { percent: unknown } }[]
  /** Empty while the cart has no delivery method: the totals say so instead of showing free shipping. */
  shipping_methods: { shipping_option_id: string | null }[]
}

/** The money of the cart, for the summary and for the button. */
export function checkoutTotals(cart: HttpTypes.StoreCart): CheckoutTotals {
  const money = (value: unknown) => Number(value ?? 0)
  const { credit_lines } = cart as { credit_lines?: CreditLineLike[] | null }
  return {
    currency_code: cart.currency_code,
    total: money(cart.total),
    item_total: money(cart.item_total),
    shipping_total: money(cart.shipping_total),
    tax_total: money(cart.tax_total),
    discount_total: money(cart.discount_total),
    credit_lines: (credit_lines ?? []).map((line) => ({
      amount: money(line?.amount),
      reference: line?.reference ?? null,
      metadata: { percent: line?.metadata?.percent ?? null },
    })),
    shipping_methods: cart.shipping_methods?.length ? [{ shipping_option_id: deliveryOptionOf(cart) ?? null }] : [],
  }
}

/**
 * The totals with the delivery option that is ticked, while the cart still holds another one or none. The server has the last
 * word: it refuses an order whose total is not the one on the button.
 */
export function totalsWith(totals: CheckoutTotals, choice: DeliveryChoice | undefined): CheckoutTotals {
  if (!choice || choice.amount === null || totals.shipping_methods[0]?.shipping_option_id === choice.id) return totals
  return {
    ...totals,
    shipping_total: choice.amount,
    total: totals.total - totals.shipping_total + choice.amount,
    shipping_methods: [{ shipping_option_id: choice.id }],
  }
}
