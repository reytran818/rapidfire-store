import type { HttpTypes } from "@medusajs/types"
import { savableFields } from "../checkout-fields"
import {
  cartGoods,
  checkoutDetails,
  checkoutTotals,
  deliveryChoices,
  deliveryFor,
  heldFields,
  paymentMethodFor,
  paymentMethodIds,
  totalsWith,
  type DeliveryChoice,
} from "../checkout-view"
import { MAIN_STORE } from "../payment-provider"

const us = { iso_2: "us", display_name: "United States" }
const home = { first_name: "Ana", last_name: "Diaz", address_1: "12 Oak St", address_2: "Apt 4", postal_code: "90001", city: "Los Angeles", country_code: "us", province: "california", phone: "3105550100", company: null }
const work = { ...home, address_1: "1 Main St", address_2: null, province: "NV", city: "Las Vegas" }
const cartOf = (more: object = {}) => ({ id: "cart_1", currency_code: "usd", region: { countries: [us] }, ...more }) as unknown as HttpTypes.StoreCart
const customer = (...addresses: object[]) => ({ email: "ana@example.com", addresses }) as unknown as HttpTypes.StoreCustomer

describe("the details a form opens with", () => {
  it("are those of the cart, with one spelling for a state", () => {
    const details = checkoutDetails(cartOf({ email: "other@example.com", shipping_address: home, billing_address: home }), customer({ id: "addr_1", ...work }))
    expect(details).toMatchObject({ email: "other@example.com", same: true, savedId: "", shipping: { address_1: "12 Oak St", province: "CA", company: "", phone: "3105550100" } })
  })

  it("are those of the account while the cart holds nothing but a country: its default address, else its first", () => {
    const fresh = cartOf({ shipping_address: { country_code: "us" } })
    const known = customer({ id: "addr_home", ...home }, { id: "addr_work", ...work, is_default_shipping: true })
    expect(checkoutDetails(fresh, known)).toMatchObject({ email: "ana@example.com", savedId: "addr_work", shipping: { city: "Las Vegas" } })
    expect(checkoutDetails(fresh, customer({ id: "addr_home", ...home }))).toMatchObject({ savedId: "addr_home" })
  })

  it("know the saved address that the cart holds already", () => {
    expect(checkoutDetails(cartOf({ shipping_address: work }), customer({ id: "addr_home", ...home }, { id: "addr_work", ...work })).savedId).toBe("addr_work")
  })

  it("offer only addresses in a country the store ships to, and never open with another one", () => {
    const details = checkoutDetails(cartOf(), customer({ id: "addr_ph", ...home, country_code: "ph", is_default_shipping: true }, { id: "addr_home", ...home }))
    expect(details.saved.map(({ id, label }) => [id, label])).toEqual([["addr_home", "Ana Diaz, 12 Oak St, Los Angeles"]])
    expect(details.shipping.address_1).toBe("12 Oak St")
  })

  it("are empty for a guest, with the only country chosen and none guessed among several", () => {
    expect(checkoutDetails(cartOf(), null)).toMatchObject({ email: "", same: true, saved: [], savedId: "", shipping: { first_name: "", country_code: "us" }, blank: { country_code: "us" } })
    expect(checkoutDetails(cartOf({ region: { countries: [us, { iso_2: "ca", display_name: "Canada" }] } }), null).shipping.country_code).toBe("")
  })

  it("keep a separate billing address", () => {
    expect(checkoutDetails(cartOf({ shipping_address: home, billing_address: work }), null)).toMatchObject({ same: false, billing: { city: "Las Vegas", province: "NV" } })
  })
})

describe("what the cart holds already", () => {
  const cart = { email: "ana@example.com", shipping_address: home, billing_address: home, shipping_methods: [{ shipping_option_id: "so_old" }, { shipping_option_id: "so_1" }] }

  it("reads like the form, so nothing is saved twice", () => {
    const held = heldFields(cartOf(cart))
    expect(held).toMatchObject({ email: "ana@example.com", "shipping_address.province": "CA", same_as_billing: "on", "billing_address.city": "", shipping_option_id: "so_1", attested: "", provider_id: "" })
    expect(savableFields(held)).toMatchObject({ email: "ana@example.com", shipping_option_id: "so_1" })
  })

  it("has the tick when the shopper gave it before on this cart", () => {
    const tick = (metadata: unknown) => heldFields(cartOf({ metadata })).attested
    expect(tick({ age_verification: { attested_at: "2026-12-25T10:00:00.000Z", cart_id: "cart_1", sig: "s" } })).toBe("on")
    // A record of the time when the store asked for a birth date: the backend refuses it, so the box stands empty.
    expect(tick({ age_verification: { dob: "1990-01-01", attested_at: "2026-12-24T10:00:00.000Z", cart_id: "cart_1", sig: "s" } })).toBe("")
    for (const other of [null, {}, { age_verification: null }, { age_verification: true }, { age_verification: {} }, { age_verified: true }]) expect(tick(other)).toBe("")
  })

  it("does not call an address complete that is only a country", () => {
    expect(savableFields(heldFields(cartOf({ email: "ana@example.com", shipping_address: { country_code: "us" } })))).toEqual({ shipping_option_id: "", attested: "" })
  })
})

describe("what is bought", () => {
  const goods = (...items: object[]) => cartGoods({ items } as unknown as HttpTypes.StoreCart)
  const eighth = { variant_id: "variant_eighth", quantity: 1 }
  const gram = { variant_id: "variant_gram", quantity: 2 }

  it("is every size with its number, whatever the order of the lines", () => {
    expect(goods(eighth, gram)).toBe(goods(gram, eighth))
    expect(goods(eighth, gram)).not.toBe(goods({ ...eighth, quantity: 2 }, gram))
    expect(goods(eighth)).not.toBe(goods({ ...gram, quantity: 1 }))
    expect(goods()).toBe("")
  })

  it("counts the lines of one size together: a bundle has a line of its own", () => {
    expect(goods(eighth, gram, eighth)).toBe(goods({ ...eighth, quantity: 2 }, gram))
  })
})

describe("delivery options", () => {
  const option = (id: string, more: object) => ({ id, name: id, price_type: "flat", ...more }) as unknown as HttpTypes.StoreCartShippingOption
  const pickup = option("pickup", { amount: 0, service_zone: { fulfillment_set: { type: "pickup", location: { address: { address_1: "1 Shop St", address_2: null, city: "Los Angeles", postal_code: "90001" } } } } })

  it("stand with the cheapest first, and pickup last although it is free", () => {
    const choices = deliveryChoices([pickup, option("fast", { amount: 25 }), option("far", { price_type: "calculated" }), option("slow", { amount: 5 })], { far: 9 })
    expect(choices.map(({ id, amount }) => [id, amount])).toEqual([["slow", 5], ["far", 9], ["fast", 25], ["pickup", 0]])
    expect(choices.at(-1)!.place).toBe("1 Shop St, Los Angeles, 90001")
  })

  it("cannot be chosen without a price, and a pickup not without the goods", () => {
    const choices = deliveryChoices([option("far", { price_type: "calculated" }), { ...pickup, insufficient_inventory: true } as typeof pickup], { far: null })
    expect(choices.map(({ id, amount, available }) => [id, amount, available])).toEqual([["far", null, false], ["pickup", 0, false]])
    expect(deliveryFor(choices, "far")).toBeUndefined()
  })

  // Medusa puts that mark on every method when an item of the cart is sold out. The order names the item, and the address is right.
  it("stay when something in the cart is sold out", () => {
    const choices = deliveryChoices([option("slow", { amount: 5, insufficient_inventory: true })], {})
    expect(choices[0].available).toBe(true)
    expect(deliveryFor(choices, "slow")?.id).toBe("slow")
  })

  it("have the first one ticked until the shopper picks another, and again when that one is gone", () => {
    const choices = deliveryChoices([option("fast", { amount: 25 }), option("slow", { amount: 5 })], {})
    expect(deliveryFor(choices, undefined)?.id).toBe("slow")
    expect(deliveryFor(choices, "fast")?.id).toBe("fast")
    expect(deliveryFor(choices, "gone")?.id).toBe("slow")
    expect(deliveryFor([], "fast")).toBeUndefined()
  })
})

describe("payment methods", () => {
  // Owner, 2026-12-25: "just make sure incarnito is the main payment method", "rapidfire is the substore".
  it("have Main Store first in every form, whatever the backend's order", () => {
    expect(paymentMethodIds(["pp_cashapp_default", "pp_crypto_default"], true)).toEqual([MAIN_STORE, "pp_cashapp_default", "pp_crypto_default"])
    expect(paymentMethodIds(["pp_cashapp_default", "pp_octopay_native"], null)).toEqual(["pp_octopay_native", "pp_cashapp_default"])
  })

  it("offer Main Store once in a sub-store, and never its own card there", () => {
    expect(paymentMethodIds(["pp_octopay_native", "pp_cashapp_default"], true)).toEqual([MAIN_STORE, "pp_cashapp_default"])
    expect(paymentMethodIds(["pp_octopay_native", "pp_cashapp_default"], false)).toEqual(["pp_cashapp_default"])
  })

  it("offer no card while nobody can say whether this is a sub-store", () => {
    expect(paymentMethodIds(["pp_octopay_native", "pp_cashapp_default"], undefined)).toEqual(["pp_cashapp_default"])
  })

  it("open with the first one, or with the one whose payment is open", () => {
    const paid = (...sessions: object[]) => cartOf({ payment_collection: { payment_sessions: sessions } })
    const ids = [MAIN_STORE, "pp_cashapp_default"]
    expect(paymentMethodFor(ids, cartOf())).toBe(MAIN_STORE)
    expect(paymentMethodFor(ids, paid({ provider_id: "pp_cashapp_default", status: "pending" }))).toBe("pp_cashapp_default")
    expect(paymentMethodFor(ids, paid({ provider_id: "pp_cashapp_default", status: "canceled" }))).toBe(MAIN_STORE)
    // It was the shopper's own choice, so nothing takes its place when it is no longer offered.
    expect(paymentMethodFor(ids, paid({ provider_id: "pp_crypto_default", status: "pending" }))).toBe("pp_crypto_default")
    expect(paymentMethodFor([], cartOf())).toBe("")
  })
})

describe("the total", () => {
  const fee = { id: "l", amount: -3.65, reference: "payment_method_fee", metadata: { percent: 5, secret: "no" } }
  const cart = cartOf({ total: "76.64", item_total: 60, shipping_total: 12.99, discount_total: null, credit_lines: [fee], shipping_methods: [{ shipping_option_id: "so_1" }] })
  const choice = (id: string, amount: number | null): DeliveryChoice => ({ id, name: id, amount, place: null, available: true })

  it("is the cart's own, in numbers, with nothing in it that is not shown", () => {
    expect(checkoutTotals(cart)).toEqual({
      currency_code: "usd", total: 76.64, item_total: 60, shipping_total: 12.99, tax_total: 0, discount_total: 0,
      credit_lines: [{ amount: -3.65, reference: "payment_method_fee", metadata: { percent: 5 } }],
      shipping_methods: [{ shipping_option_id: "so_1" }],
    })
    expect(checkoutTotals(cartOf()).shipping_methods).toEqual([])
  })

  it("follows the option that is ticked while the cart holds another one or none", () => {
    const totals = checkoutTotals(cart)
    expect(totalsWith(totals, choice("so_1", 12.99))).toBe(totals)
    expect(totalsWith(totals, undefined)).toBe(totals)
    expect(totalsWith(totals, choice("so_2", null))).toBe(totals)
    const express = totalsWith(totals, choice("so_2", 25))
    expect(express.total).toBeCloseTo(88.65)
    expect(express).toMatchObject({ shipping_total: 25, shipping_methods: [{ shipping_option_id: "so_2" }] })
    expect(totalsWith(checkoutTotals(cartOf({ total: 60, item_total: 60 })), choice("so_1", 12.99)).total).toBeCloseTo(72.99)
  })
})
