import { createHash } from "node:crypto"
import { addressKey, keysForOrder, matchKeyFrom, MATCH_KEY_ENV, MatchKeyMissingError, requireMatchKey } from "../normalize"

// Review finding 2: contact digests must be keyed (HMAC) so rows cannot be tested offline against guessed emails,
// phones or addresses. Review finding 9: a unit written on address line 1 or line 2 is the same destination.
const KEY_A = matchKeyFrom({ [MATCH_KEY_ENV]: "a".repeat(40) })
const KEY_B = matchKeyFrom({ [MATCH_KEY_ENV]: "b".repeat(40) })
const ready = (k: ReturnType<typeof matchKeyFrom>) => {
  if (!k.ok) throw new Error(k.message)
  return k
}

describe("keyed match digests", () => {
  it("never equals an unkeyed SHA-256 of the value, with or without the old fixed prefix", () => {
    const keys = keysForOrder({ email: "buyer@example.com", phone: "555 010 2030" }, ready(KEY_A))
    const plain = (v: string) => createHash("sha256").update(v).digest("hex")
    for (const guess of [plain("buyer@example.com"), plain("rf-ship-email:buyer@example.com")]) {
      expect(guess.startsWith(keys.email_digest!)).toBe(false)
    }
    expect(plain("rf-ship-phone:5550102030").startsWith(keys.phone_digest!)).toBe(false)
  })

  it("depends on the secret key: another key gives other digests and another key id", () => {
    const a = keysForOrder({ email: "buyer@example.com" }, ready(KEY_A))
    const b = keysForOrder({ email: "buyer@example.com" }, ready(KEY_B))
    expect(a.email_digest).not.toBe(b.email_digest)
    expect(a.key_id).not.toBe(b.key_id)
    expect(a.key_id).toMatch(/^v2\.[0-9a-f]{12}$/)
    // The key id names the key without revealing it.
    expect(a.key_id).not.toContain("aaaa")
  })

  it("refuses to run without a key (no fallback to a plain hash)", () => {
    for (const env of [{}, { [MATCH_KEY_ENV]: "" }, { [MATCH_KEY_ENV]: "short-key" }]) {
      const k = matchKeyFrom(env)
      expect(k.ok).toBe(false)
      if (!k.ok) expect(k.message).toContain(MATCH_KEY_ENV)
    }
    expect(() => requireMatchKey({})).toThrow(MatchKeyMissingError)
    expect(() => keysForOrder({ email: "buyer@example.com" }, matchKeyFrom({}) as never)).toThrow(MatchKeyMissingError)
  })

  it("puts the unit in the same place whichever address line holds it", () => {
    const zip = "90001"
    const forms = [
      { address_1: "12 Example Street Unit 4", address_2: "" },
      { address_1: "12 Example Street", address_2: "Unit 4" },
      { address_1: "12 Example St #4", address_2: null },
      { address_1: "12 example st", address_2: "apt. 4" },
      { address_1: "12 Example St", address_2: "4" },
      { address_1: "12 Example St, Suite 4", address_2: undefined },
    ]
    const keys = forms.map((f) => addressKey({ ...f, postal_code: zip }))
    expect(new Set(keys).size).toBe(1)
    expect(keys[0]).toBe("12 example st|4|90001")
    const digests = forms.map((f) => keysForOrder({ shipping_address: { ...f, postal_code: zip } }, ready(KEY_A)).address_digest)
    expect(new Set(digests).size).toBe(1)
    expect(addressKey({ address_1: "12 Example St", address_2: "Unit 5", postal_code: zip })).not.toBe(keys[0])
    expect(addressKey({ address_1: "12 Example St", address_2: "", postal_code: zip })).toBe("12 example st||90001")
  })
})
