import { addressDialogErrors, firstAddressError } from "../address-dialog"

const full = { first_name: "Ana", last_name: "Diaz", address_1: "12 Oak St", city: "Los Angeles", province: "CA", postal_code: "90001", country_code: "us" }
const read = (values: Record<string, string>) => (name: string) => values[name]

it("accepts a complete address", () => {
  expect(addressDialogErrors(read(full))).toEqual({})
})

it("names every empty required field, and the first in the order they stand", () => {
  const errors = addressDialogErrors(read({}))
  expect(Object.keys(errors).sort()).toEqual(["address_1", "city", "country_code", "first_name", "last_name", "postal_code", "province"])
  expect(errors.province).toBe("Choose a state.")
  expect(firstAddressError(errors)).toBe("first_name")
  expect(firstAddressError(addressDialogErrors(read({ ...full, city: "  ", province: "" })))).toBe("city")
})

it("asks for a state only in the US", () => {
  expect(addressDialogErrors(read({ ...full, province: "", country_code: "ca" }))).toEqual({})
  expect(addressDialogErrors(read({ ...full, province: "", country_code: "us" })).province).toBe("Choose a state.")
  expect(addressDialogErrors(read({ ...full, postal_code: "", country_code: "ca" })).postal_code).toBe("Enter a postal code.")
})
