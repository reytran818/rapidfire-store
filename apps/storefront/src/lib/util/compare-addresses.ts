import { usStateCode } from "./address"

const FIELDS = [
  "first_name",
  "last_name",
  "address_1",
  "address_2",
  "company",
  "postal_code",
  "city",
  "country_code",
  "province",
  "phone",
] as const

const read = (address: object, field: (typeof FIELDS)[number]): string => {
  const value = String((address as Record<string, unknown>)[field] ?? "").trim()
  return field === "province" ? usStateCode(value) ?? value : value
}

/** Whether two addresses are the same. A blank field is blank whether saved as "" or null, and a US state counts in any spelling. */
export default function compareAddresses(address1: object, address2: object) {
  return FIELDS.every((field) => read(address1, field) === read(address2, field))
}
