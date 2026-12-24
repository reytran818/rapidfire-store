import { shouldClaimCart } from "../claim"

const base = { signedIn: true, cartCustomerId: null, stateSignedIn: false, alreadyTried: false }

describe("shouldClaimCart", () => {
  it("claims an unowned cart for a signed-in shopper once", () => {
    expect(shouldClaimCart(base)).toBe(true)
    expect(shouldClaimCart({ ...base, alreadyTried: true })).toBe(false)
  })
  it("never claims for a signed-out shopper", () => {
    expect(shouldClaimCart({ ...base, signedIn: false })).toBe(false)
  })
  it("does nothing when the cart already has a customer or the server already sees the shopper", () => {
    expect(shouldClaimCart({ ...base, cartCustomerId: "cus_1" })).toBe(false)
    expect(shouldClaimCart({ ...base, stateSignedIn: true })).toBe(false)
  })
})
