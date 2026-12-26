import type { HttpTypes } from "@medusajs/types"
import { changedDetails, deliveryOptionOf } from "../checkout-changes"
import { readFields } from "../checkout-fields"

const home = {
  email: "ana@example.com",
  "shipping_address.first_name": "Ana",
  "shipping_address.last_name": "Lee",
  "shipping_address.address_1": "12 Oak St",
  "shipping_address.address_2": "Apt 4",
  "shipping_address.city": "Los Angeles",
  "shipping_address.postal_code": "90001",
  "shipping_address.country_code": "us",
  "shipping_address.province": "California",
  same_as_billing: "on",
}
const cartWith = (saved: object | null) => ({ id: "cart_1", ...saved }) as unknown as HttpTypes.StoreCart
const changed = (saved: object | null, fields: Record<string, string>) => changedDetails(cartWith(saved), readFields(fields))
const saved = changed(null, home)!

it("keeps the apartment and one spelling of the state, for billing too", () => {
  expect(saved.shipping_address).toMatchObject({ address_1: "12 Oak St", address_2: "Apt 4", province: "CA", postal_code: "90001" })
  expect(saved.billing_address).toEqual(saved.shipping_address)
})

it("keeps a separate billing address with its own apartment", () => {
  const separate = changed(saved, {
    ...home, same_as_billing: "", "billing_address.address_1": "9 Elm St", "billing_address.address_2": "Suite 200",
    "billing_address.country_code": "us", "billing_address.province": "tx",
  })!
  expect(separate.shipping_address).toMatchObject({ address_2: "Apt 4" })
  expect(separate.billing_address).toMatchObject({ address_1: "9 Elm St", address_2: "Suite 200", province: "TX" })
})

it("writes nothing that the cart holds already, however the state or the email is spelled", () => {
  expect(changed(saved, home)).toBeNull()
  expect(changed(saved, { ...home, "shipping_address.province": "ca", email: "Ana@Example.com" })).toBeNull()
})

it("writes the longer ZIP code with its hyphen, once, and leaves the codes of other countries alone", () => {
  const long = { ...home, "shipping_address.postal_code": "900011234" }
  const written = changed(saved, long)!
  expect(written.shipping_address).toMatchObject({ postal_code: "90001-1234" })
  expect(changed(written, long)).toBeNull()
  expect(changed(written, { ...home, "shipping_address.postal_code": "90001-1234" })).toBeNull()
  expect(changed(saved, { ...long, "shipping_address.country_code": "br" })!.shipping_address).toMatchObject({ postal_code: "900011234" })
})

it.each([
  ["email", "ana@example.org"],
  ["shipping_address.address_2", ""],
  ["shipping_address.postal_code", "90002"],
  ["shipping_address.phone", "2135550100"],
])("writes everything again when %s is another one", (name, value) => {
  expect(changed(saved, { ...home, [name]: value })).toMatchObject({ email: expect.any(String), shipping_address: expect.any(Object), billing_address: expect.any(Object) })
})

it("writes the contact of a cart that only knows the country", () => {
  expect(changed({ email: null, shipping_address: { country_code: "us" }, billing_address: null }, home)).toEqual(saved)
})

it("reads the delivery option from the newest method of the cart", () => {
  expect(deliveryOptionOf(cartWith({ shipping_methods: [{ shipping_option_id: "so_old" }, { shipping_option_id: "so_new" }] }))).toBe("so_new")
  expect(deliveryOptionOf(cartWith({ shipping_methods: [] }))).toBeUndefined()
  expect(deliveryOptionOf(cartWith({}))).toBeUndefined()
})
