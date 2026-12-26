import { createHmac } from "node:crypto"
import {
  createAgeVerification,
  getAgeVerificationSecret,
  hasValidAgeVerification,
} from "../age-verification"

const SECRET = "test-age-secret"
const NOW = new Date("2026-12-25T20:00:00Z")
const CART = "cart_01"

const accepts = (record: unknown, cartId = CART, secret = SECRET) =>
  hasValidAgeVerification({ age_verification: record }, cartId, secret)

describe("signed 21+ record", () => {
  it("accepts a record the server created for this cart", () => {
    expect(accepts(createAgeVerification(CART, NOW, SECRET))).toBe(true)
  })

  it("keeps the time of the tick, the cart and the signature, and nothing about the shopper", () => {
    expect(createAgeVerification(CART, NOW, SECRET)).toEqual({
      attested_at: "2026-12-25T20:00:00.000Z",
      cart_id: CART,
      sig: expect.stringMatching(/^[0-9a-f]{64}$/),
    })
  })

  it("rejects a record written straight into metadata (no signature)", () => {
    expect(accepts({ attested_at: NOW.toISOString(), cart_id: CART })).toBe(false)
  })

  it("rejects a forged signature, whatever its length", () => {
    for (const sig of ["0".repeat(64), "0", ""]) {
      expect(accepts({ attested_at: NOW.toISOString(), cart_id: CART, sig })).toBe(false)
    }
  })

  it("rejects a record signed with another secret", () => {
    expect(accepts(createAgeVerification(CART, NOW, "other"))).toBe(false)
  })

  it("rejects a record copied from another cart", () => {
    const record = createAgeVerification("cart_other", NOW, SECRET)
    expect(accepts(record)).toBe(false)
    // Rewriting cart_id to match breaks the signature.
    expect(accepts({ ...record, cart_id: CART })).toBe(false)
  })

  it("rejects a record whose time was edited", () => {
    const record = createAgeVerification(CART, NOW, SECRET)
    expect(accepts({ ...record, attested_at: "2026-12-26T20:00:00.000Z" })).toBe(false)
  })

  it("rejects a record of the time when a date of birth was signed: the shopper ticks again", () => {
    const old = { dob: "1990-05-17", attested_at: NOW.toISOString(), cart_id: CART }
    const sig = createHmac("sha256", SECRET)
      .update(`age-verification:v1:${CART}:${old.dob}:${old.attested_at}`)
      .digest("hex")
    expect(accepts({ ...old, sig })).toBe(false)
  })

  it("rejects missing or malformed metadata, and a cart without an id", () => {
    for (const metadata of [undefined, null, {}, { age_verification: "yes" }, { age_verification: null }, { age_verification: { attested_at: 1, cart_id: CART, sig: 2 } }]) {
      expect(hasValidAgeVerification(metadata as any, CART, SECRET)).toBe(false)
    }
    expect(accepts(createAgeVerification("", NOW, SECRET), "")).toBe(false)
  })
})

describe("getAgeVerificationSecret", () => {
  it("prefers AGE_VERIFICATION_SECRET and falls back to JWT_SECRET", () => {
    expect(
      getAgeVerificationSecret({
        AGE_VERIFICATION_SECRET: "age",
        JWT_SECRET: "jwt",
      })
    ).toBe("age")
    expect(getAgeVerificationSecret({ JWT_SECRET: "jwt" })).toBe("jwt")
  })

  it("fails loudly when neither is set", () => {
    expect(() => getAgeVerificationSecret({})).toThrow(
      "AGE_VERIFICATION_SECRET (or JWT_SECRET) is not set"
    )
  })
})
