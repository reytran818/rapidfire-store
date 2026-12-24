import {
  createAgeVerification,
  getAgeVerificationSecret,
  hasValidAgeVerification,
  signAgeVerification,
} from "../age-verification"

const SECRET = "test-age-secret"
const NOW = new Date("2026-10-11T20:00:00Z") // 13:00 on 2026-10-11 in Los Angeles
const CART = "cart_01"

describe("signed age verification", () => {
  it("accepts a record the server created for this cart", () => {
    const record = createAgeVerification(CART, "1990-05-17", NOW, SECRET)
    expect(
      hasValidAgeVerification({ age_verification: record }, CART, NOW, SECRET)
    ).toBe(true)
  })

  it("rejects a record written straight into metadata (no signature)", () => {
    const forged = {
      dob: "1990-05-17",
      attested_at: NOW.toISOString(),
    }
    expect(
      hasValidAgeVerification({ age_verification: forged }, CART, NOW, SECRET)
    ).toBe(false)
  })

  it("rejects a forged signature", () => {
    const forged = {
      dob: "1990-05-17",
      attested_at: NOW.toISOString(),
      cart_id: CART,
      sig: "0".repeat(64),
    }
    expect(
      hasValidAgeVerification({ age_verification: forged }, CART, NOW, SECRET)
    ).toBe(false)
  })

  it("rejects a record signed with another secret", () => {
    const record = createAgeVerification(CART, "1990-05-17", NOW, "other")
    expect(
      hasValidAgeVerification({ age_verification: record }, CART, NOW, SECRET)
    ).toBe(false)
  })

  it("rejects a record copied from another cart", () => {
    const record = createAgeVerification("cart_other", "1990-05-17", NOW, SECRET)
    expect(
      hasValidAgeVerification({ age_verification: record }, CART, NOW, SECRET)
    ).toBe(false)
    // Rewriting cart_id to match breaks the signature.
    expect(
      hasValidAgeVerification(
        { age_verification: { ...record, cart_id: CART } },
        CART,
        NOW,
        SECRET
      )
    ).toBe(false)
  })

  it("rejects a record whose date of birth was edited", () => {
    const record = createAgeVerification(CART, "1990-05-17", NOW, SECRET)
    expect(
      hasValidAgeVerification(
        { age_verification: { ...record, dob: "2010-05-17" } },
        CART,
        NOW,
        SECRET
      )
    ).toBe(false)
  })

  it("rejects a validly signed record for someone under 21", () => {
    // Signed over a dob that is under 21 (e.g. a 20 year old), which the route
    // would never sign: the hook still refuses it.
    const dob = "2005-10-12"
    const attested_at = NOW.toISOString()
    const sig = signAgeVerification({ cart_id: CART, dob, attested_at }, SECRET)
    expect(
      hasValidAgeVerification(
        { age_verification: { dob, attested_at, cart_id: CART, sig } },
        CART,
        NOW,
        SECRET
      )
    ).toBe(false)
  })

  it("accepts someone who turns 21 today (America/Los_Angeles)", () => {
    const record = createAgeVerification(CART, "2005-10-11", NOW, SECRET)
    expect(
      hasValidAgeVerification({ age_verification: record }, CART, NOW, SECRET)
    ).toBe(true)
  })

  it("rejects missing or malformed metadata", () => {
    for (const metadata of [
      undefined,
      null,
      {},
      { age_verification: "yes" },
      { age_verification: { dob: "1990-05-17" } },
    ]) {
      expect(
        hasValidAgeVerification(metadata as any, CART, NOW, SECRET)
      ).toBe(false)
    }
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
