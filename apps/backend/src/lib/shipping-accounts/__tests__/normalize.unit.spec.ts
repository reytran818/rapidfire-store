import { addressKey, keysForOrder as keysWith, matchKeyFrom, normalisePhone, personKeysOf } from "../normalize"

const KEY = matchKeyFrom({ SHIPPING_ACCOUNTS_MATCH_KEY: "k".repeat(40) })
const keysForOrder = (o: Parameters<typeof keysWith>[0]) => keysWith(o, KEY as never)

describe("shipping account match keys", () => {
  it("normalises phone numbers to the last ten digits of a US number", () => {
    expect(normalisePhone("(555) 010-2030")).toBe("5550102030")
    expect(normalisePhone("+1 555 010 2030")).toBe("5550102030")
    expect(normalisePhone("1-555-010-2030")).toBe("5550102030")
    expect(normalisePhone("12345")).toBeNull()
    expect(normalisePhone("")).toBeNull()
    expect(normalisePhone(undefined)).toBeNull()
  })

  it("normalises street, unit and ZIP so spelling differences still match", () => {
    const a = addressKey({ address_1: "12 Example Street", address_2: "Apt 4", postal_code: "90001-1234" })
    const b = addressKey({ address_1: "12  example st.", address_2: "#4", postal_code: "90001" })
    expect(a).toBe(b)
    expect(addressKey({ address_1: "12 Example Street", address_2: "Apt 5", postal_code: "90001" })).not.toBe(a)
    expect(addressKey({ address_1: "", postal_code: "90001" })).toBeNull()
    expect(addressKey({ address_1: "12 Example St", postal_code: "" })).toBeNull()
    expect(addressKey(null)).toBeNull()
  })

  it("stores digests, never the raw email, phone or address", () => {
    const keys = keysForOrder({
      customer_id: "cus_1",
      email: "Buyer.Name+tag@GoogleMail.com",
      phone: "555 010 2030",
      shipping_address: { address_1: "12 Example St", postal_code: "90001", phone: null },
    })
    expect(keys.customer_id).toBe("cus_1")
    expect(keys.email_digest).toMatch(/^[0-9a-f]{32}$/)
    expect(keys.phone_digest).toMatch(/^[0-9a-f]{32}$/)
    expect(keys.address_digest).toMatch(/^[0-9a-f]{32}$/)
    expect(JSON.stringify(keys)).not.toContain("buyer")
    expect(JSON.stringify(keys)).not.toContain("5550102030")
    // Gmail dots, +tags and googlemail are the same mailbox.
    expect(keysForOrder({ email: "buyername@gmail.com" }).email_digest).toBe(keys.email_digest)
  })

  it("falls back to the shipping address phone", () => {
    const a = keysForOrder({ shipping_address: { phone: "555 010 2030", address_1: "", postal_code: "" } })
    const b = keysForOrder({ phone: "5550102030" })
    expect(a.phone_digest).toBe(b.phone_digest)
    expect(a.address_digest).toBeNull()
  })

  it("lists person keys by kind", () => {
    expect(personKeysOf({ customer_id: "cus_1", email_digest: "e", phone_digest: null, address_digest: "a" })).toEqual(["customer:cus_1", "email:e", "address:a"])
  })
})
