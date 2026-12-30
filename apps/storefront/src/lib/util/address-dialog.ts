/** What the address dialog needs before Save, in the order the fields stand, with the sentence shown under a field that is empty. */
export type AddressDialogErrors = Record<string, string>

export const ADDRESS_DIALOG_ORDER = ["first_name", "last_name", "address_1", "city", "province", "postal_code", "country_code"] as const

/** `read(name)` is what the field holds now. A state is asked for only in the US; other countries may have none. */
export function addressDialogErrors(read: (name: string) => string | null | undefined): AddressDialogErrors {
  const has = (name: string) => (read(name) ?? "").trim() !== ""
  const country = (read("country_code") ?? "").trim().toLowerCase()
  const us = (country || "us") === "us"
  const errors: AddressDialogErrors = {}
  if (!has("first_name")) errors.first_name = "Enter a first name."
  if (!has("last_name")) errors.last_name = "Enter a last name."
  if (!has("address_1")) errors.address_1 = "Enter a street address."
  if (!has("city")) errors.city = "Enter a city."
  if (us && !has("province")) errors.province = "Choose a state."
  if (!has("postal_code")) errors.postal_code = us ? "Enter a ZIP code." : "Enter a postal code."
  if (!has("country_code")) errors.country_code = "Choose a country."
  return errors
}

/** The first field with an error, in the order the fields stand. */
export const firstAddressError = (errors: AddressDialogErrors): string | undefined =>
  ADDRESS_DIALOG_ORDER.find((name) => errors[name])
