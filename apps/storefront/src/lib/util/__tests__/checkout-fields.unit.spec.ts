import { ageErrors, detailErrors, firstError, readFields, savableFields } from "../checkout-fields"

const home = {
  email: "ana@example.com",
  "shipping_address.phone": "",
  "shipping_address.first_name": "Ana",
  "shipping_address.last_name": "Diaz",
  "shipping_address.address_1": "12 Oak St",
  "shipping_address.address_2": "",
  "shipping_address.company": "",
  "shipping_address.city": "Los Angeles",
  "shipping_address.province": "CA",
  "shipping_address.postal_code": "90001",
  "shipping_address.country_code": "us",
  same_as_billing: "on",
}
const wrong = (change: Record<string, string>) => detailErrors({ ...home, ...change })

describe("contact and address", () => {
  it("has nothing to say about a complete US address", () => {
    expect(detailErrors(home)).toEqual({})
  })

  it.each([
    ["email", "Enter your email so we can send your order confirmation."],
    ["shipping_address.first_name", "Enter your first name."],
    ["shipping_address.last_name", "Enter your last name."],
    ["shipping_address.address_1", "Enter your street address."],
    ["shipping_address.city", "Enter your city."],
    ["shipping_address.province", "Choose your state."],
    ["shipping_address.postal_code", "Enter your ZIP code."],
    ["shipping_address.country_code", "Choose your country."],
  ])("asks for %s", (name, text) => {
    expect(wrong({ [name]: "" })).toEqual({ [name]: text })
  })

  it.each(["shipping_address.phone", "shipping_address.address_2", "shipping_address.company"])("does not need %s", (name) => {
    expect(wrong({ [name]: "" })).toEqual({})
  })

  it.each(["ana", "ana@", "ana@example", "ana@example.c", "ana example@x.com", "ana@exa_mple.com", "ana@@example.com", "ana..diaz@example.com", ".ana@example.com", "ana.@example.com", "ana@example..com", "ana@-example.com", "ana@example.com,", "äna@example.com"])(
    "sees that %p is no email address",
    (email) => expect(wrong({ email })).toEqual({ email: "That email does not look right. Check it for typos." })
  )
  it.each(["ANA@Example.COM", "ana+shop@example.co.uk", "o'neil_1-x@sub.example.org"])("takes %p", (email) => expect(wrong({ email })).toEqual({}))

  it.each(["9000", "900011", "90001-12", "9000l", "90001 1234", "SW1A 1AA"])("refuses the ZIP code %p", (zip) => {
    expect(wrong({ "shipping_address.postal_code": zip })).toEqual({ "shipping_address.postal_code": "Enter a 5-digit ZIP code." })
  })
  it.each(["90001-1234", "900011234"])("takes the ZIP+4 code %p", (zip) => expect(wrong({ "shipping_address.postal_code": zip })).toEqual({}))

  it.each(["310555010", "555-0100", "31055501001", "+44 7911 123456", "call me"])("refuses the phone number %p", (phone) => {
    expect(wrong({ "shipping_address.phone": phone })).toEqual({ "shipping_address.phone": "Enter a 10-digit phone number, or leave it blank." })
  })
  it.each(["3105550100", "(310) 555-0100", "+1 310.555.0100", "1-310-555-0100"])("takes the phone number %p", (phone) => {
    expect(wrong({ "shipping_address.phone": phone })).toEqual({})
  })

  it("asks for a state again when the saved one is none", () => {
    expect(wrong({ "shipping_address.province": "TEST" })).toEqual({ "shipping_address.province": "Choose your state." })
    expect(wrong({ "shipping_address.province": "California" })).toEqual({})
  })

  it("keeps US rules to US addresses", () => {
    const abroad = { "shipping_address.country_code": "ca", "shipping_address.province": "", "shipping_address.postal_code": "K1A 0B1", "shipping_address.phone": "613 555 01" }
    expect(wrong(abroad)).toEqual({})
    expect(wrong({ ...abroad, "shipping_address.postal_code": "" })).toEqual({ "shipping_address.postal_code": "Enter your postal code." })
  })

  it("checks a billing address only when it is a different one", () => {
    const empty = { "billing_address.first_name": "", "billing_address.country_code": "us", "billing_address.phone": "12" }
    expect(wrong(empty)).toEqual({})
    expect(wrong({ ...empty, same_as_billing: "" })).toEqual({
      "billing_address.first_name": "Enter your first name.",
      "billing_address.last_name": "Enter your last name.",
      "billing_address.address_1": "Enter your street address.",
      "billing_address.city": "Enter your city.",
      "billing_address.province": "Choose your state.",
      "billing_address.postal_code": "Enter your ZIP code.",
      "billing_address.phone": "Enter a 10-digit phone number, or leave it blank.",
    })
  })
})

describe("21 or older", () => {
  it("is one tick, without a date of birth", () => {
    expect(ageErrors({ attested: "on" })).toEqual({})
    expect(ageErrors({ attested: "" })).toEqual({ attested: "Confirm that you are 21 or older to continue." })
    expect(ageErrors({})).toEqual({ attested: "Confirm that you are 21 or older to continue." })
    const form = new FormData()
    form.set("date_of_birth", "1990-01-01")
    expect(readFields(form)).not.toHaveProperty("date_of_birth")
  })
})

describe("the form", () => {
  it("is read by name, without spaces around the answers, and without anything else that was sent", () => {
    const form = new FormData()
    form.set("email", "  ana@example.com ")
    form.set("shipping_address.city", "Los Angeles\n")
    form.set("total", "1")
    const fields = readFields(form)
    expect(fields.email).toBe("ana@example.com")
    expect(fields["shipping_address.city"]).toBe("Los Angeles")
    expect(fields["billing_address.city"]).toBe("")
    expect(fields).not.toHaveProperty("total")
    // What a browser sends to the server goes through the same sieve.
    expect(readFields({ email: "ana@example.com", total: "1" })).not.toHaveProperty("total")
  })

  it("starts with the mistake that stands highest on the screen", () => {
    const errors = { ...ageErrors({}), ...detailErrors({ ...home, "shipping_address.postal_code": "", "shipping_address.address_1": "" }) }
    expect(firstError(errors)).toBe("shipping_address.address_1")
    expect(firstError(ageErrors({}))).toBe("attested")
    expect(firstError({})).toBeUndefined()
  })
})

describe("what is worth saving before the press", () => {
  const form = readFields({ ...home, shipping_option_id: "so_1", attested: "on", provider_id: "pp_cashapp_default" })

  it("is everything but the payment method and the delivery window once the address is complete", () => {
    const { provider_id: _, delivery_window: __, ...rest } = form
    expect(savableFields(form)).toEqual(rest)
  })

  it.each<Record<string, string>>([{ email: "ana@" }, { "shipping_address.postal_code": "900" }, { same_as_billing: "" }])("is only the choices while %p is not right yet", (change) => {
    expect(savableFields({ ...form, ...change })).toEqual({ shipping_option_id: "so_1", attested: "on" })
  })
})
