import medusaError, { OVER_STOCK_MESSAGE } from "../medusa-error"
import { ShopperMessage } from "../action-result"

// QA walk finding 9: Medusa's own inventory refusals ("Some variant does not have the required inventory", and the
// inventory module's texts that name internal item and location ids) reached shoppers verbatim. They become the store's
// plain wording with the same status; every other refusal keeps the server's text.
const fetchError = (message: string, status = 400) => Object.assign(new Error(message), { status })
const thrown = (error: unknown) => {
  try {
    medusaError(error)
  } catch (e) {
    return e as Error & { status?: number }
  }
  throw new Error("medusaError did not throw")
}

it.each([
  "Some variant does not have the required inventory",
  "Not enough stock available for item iitem_01ABC at location sloc_01XYZ",
  "Item iitem_01ABC is not stocked at location sloc_01XYZ",
  "Item iitem_01ABC is not stocked at location sloc_01XYZ, Item iitem_02 is not stocked at location sloc_01XYZ",
])("maps %s to the plain over-stock wording with the same status", (raw) => {
  const error = thrown(fetchError(raw))
  expect(error).toBeInstanceOf(ShopperMessage)
  expect(error.message).toBe(OVER_STOCK_MESSAGE)
  expect(error.status).toBe(400)
  expect(error.message).not.toMatch(/iitem_|sloc_|variant/)
})

it("tells a shopper that a delivery method is not offered for the address", () => {
  const error = thrown(fetchError("Shipping Options are invalid for cart."))
  expect(error.message).toBe("This delivery method is not available for your address. Please choose another one.")
  expect(error.status).toBe(400)
})

it("keeps every other refusal's own text", () => {
  expect(thrown(fetchError("Age verification required")).message).toBe("Age verification required")
})
