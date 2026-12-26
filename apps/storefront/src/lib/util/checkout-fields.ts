import { usStateCode } from "./address"

/**
 * What the checkout form asks for and what is wrong with an answer. The browser checks before it sends anything, and the server
 * action checks again with this same file, so a shopper reads one text for one mistake. The backend still decides: it refuses an
 * address or an order that gets past this.
 */

/** Everything the form sends, by field name, without spaces around it. */
export type CheckoutFields = Record<string, string>
/** What is wrong, by field name. Empty when nothing is. */
export type FieldErrors = Record<string, string>

const PARTS = ["first_name", "last_name", "address_1", "address_2", "company", "city", "province", "postal_code", "country_code"]
const address = (prefix: string) => PARTS.map((part) => `${prefix}.${part}`)

/** In the order they stand on the screen, so the first mistake is the first one a shopper meets. */
const FIELDS = [
  "email",
  "shipping_address.phone",
  ...address("shipping_address"),
  "same_as_billing",
  ...address("billing_address"),
  "billing_address.phone",
  "shipping_option_id",
  "delivery_window",
  "attested",
  "provider_id",
]

/** The known fields of a form, or of the fields a browser sent to the server: whatever else came along is dropped. */
export const readFields = (from: FormData | CheckoutFields): CheckoutFields =>
  Object.fromEntries(FIELDS.map((name) => [name, String((from instanceof FormData ? from.get(name) : from?.[name]) ?? "").trim()]))

export const firstError = (errors: FieldErrors): string | undefined => FIELDS.find((name) => errors[name])

export const withoutError = (errors: FieldErrors, name: string): FieldErrors =>
  errors[name] ? Object.fromEntries(Object.entries(errors).filter(([key]) => key !== name)) : errors

// What the backend takes for an email address (zod's own pattern). A looser check here would let a typo through to a refusal that
// was not written for shoppers.
const EMAIL = /^(?!\.)(?!.*\.\.)[a-z0-9_'+\-.]*[a-z0-9_+-]@([a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/i

/** What is wrong with an email address, or null. `missing` says why this form asks for one. */
export const emailError = (email: string, missing: string): string | null =>
  !email ? missing : EMAIL.test(email) ? null : "That email does not look right. Check it for typos."

const REQUIRED: Array<[part: string, text: string]> = [
  ["first_name", "Enter your first name."],
  ["last_name", "Enter your last name."],
  ["address_1", "Enter your street address."],
  ["city", "Enter your city."],
  ["country_code", "Choose your country."],
]

function addressErrors(fields: CheckoutFields, prefix: string): FieldErrors {
  const errors: FieldErrors = {}
  const read = (part: string) => fields[`${prefix}.${part}`] ?? ""
  const wrong = (part: string, text: string) => { errors[`${prefix}.${part}`] = text }
  for (const [part, text] of REQUIRED) if (!read(part)) wrong(part, text)
  const zip = read("postal_code")
  if ((read("country_code") || "us") !== "us") {
    if (!zip) wrong("postal_code", "Enter your postal code.")
    return errors
  }
  if (!usStateCode(read("province"))) wrong("province", "Choose your state.")
  if (!zip) wrong("postal_code", "Enter your ZIP code.")
  // The number keyboard of an iPhone has no hyphen for the longer code.
  else if (!/^\d{5}(-?\d{4})?$/.test(zip)) wrong("postal_code", "Enter a 5-digit ZIP code.")
  const digits = read("phone").replace(/\D/g, "")
  if (read("phone") && !/^1?\d{10}$/.test(digits)) wrong("phone", "Enter a 10-digit phone number, or leave it blank.")
  return errors
}

/** Contact, delivery address and, unless it is the same one, billing address. */
export function detailErrors(fields: CheckoutFields): FieldErrors {
  const email = emailError(fields.email, "Enter your email so we can send your order confirmation.")
  return {
    ...(email ? { email } : {}),
    ...addressErrors(fields, "shipping_address"),
    ...(fields.same_as_billing ? {} : addressErrors(fields, "billing_address")),
  }
}

/** The 21+ tick. */
export const ageErrors = (fields: CheckoutFields): FieldErrors =>
  fields.attested ? {} : { attested: "Confirm that you are 21 or older to continue." }

/**
 * What is worth saving before the press: the contact and the addresses once they are complete, the delivery option and the tick.
 * The payment method is not among them, its payment opens with the press. A delivery window is reserved with a button of its own.
 */
export function savableFields(fields: CheckoutFields): CheckoutFields {
  const { shipping_option_id, attested, provider_id: _, delivery_window: __, ...details } = fields
  return { ...(firstError(detailErrors(fields)) ? {} : details), shipping_option_id, attested }
}
