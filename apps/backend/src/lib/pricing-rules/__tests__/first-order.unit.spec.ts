import { firstOrderShippingApplies, isFirstOrder, normaliseBuyerEmail } from "../first-order"

describe("normaliseBuyerEmail", () => {
  it("lower-cases, trims and drops +tags", () => {
    expect(normaliseBuyerEmail("  Jane.Doe+promo@Example.COM ")).toBe("jane.doe@example.com")
  })
  it("ignores dots and the googlemail alias only for Gmail", () => {
    expect(normaliseBuyerEmail("j.a.n.e@gmail.com")).toBe("jane@gmail.com")
    expect(normaliseBuyerEmail("jane@googlemail.com")).toBe("jane@gmail.com")
    expect(normaliseBuyerEmail("j.ane+x@GoogleMail.com")).toBe("jane@gmail.com")
    expect(normaliseBuyerEmail("j.ane@example.com")).toBe("j.ane@example.com")
  })
  it("rejects things that are not email addresses", () => {
    for (const bad of [null, undefined, "", "nope", "@x.com", "a@", "a b@c.com", 5]) {
      expect(normaliseBuyerEmail(bad)).toBeNull()
    }
  })
})

describe("isFirstOrder", () => {
  const order = (over: Record<string, unknown>) => ({ id: "o1", status: "completed", customer_id: null, email: null, ...over })

  it("is first when there are no orders", () => {
    expect(isFirstOrder({ customerId: "cus_1", email: "a@example.com", orders: [] })).toBe(true)
  })
  it("is not first with a pending or completed order of the same customer", () => {
    expect(isFirstOrder({ customerId: "cus_1", orders: [order({ customer_id: "cus_1", status: "pending" })] })).toBe(false)
    expect(isFirstOrder({ customerId: "cus_1", orders: [order({ customer_id: "cus_1" })] })).toBe(false)
  })
  it("cancelled orders do not count (both spellings)", () => {
    expect(isFirstOrder({ customerId: "cus_1", orders: [order({ customer_id: "cus_1", status: "canceled" })] })).toBe(true)
    expect(isFirstOrder({ customerId: "cus_1", orders: [order({ customer_id: "cus_1", status: "cancelled" })] })).toBe(true)
  })
  it("a guest is matched by normalised email: case, +tag and Gmail dots", () => {
    const prior = [order({ email: "Jane.Doe@gmail.com" })]
    expect(isFirstOrder({ email: "janedoe+deal@googlemail.com", orders: prior })).toBe(false)
    expect(isFirstOrder({ email: "someone.else@gmail.com", orders: prior })).toBe(true)
  })
  it("a draft order (staff-created, never placed) does not count", () => {
    expect(isFirstOrder({ customerId: "cus_1", orders: [order({ customer_id: "cus_1", status: "draft" })] })).toBe(true)
  })
  it("a cancelled guest order does not count either", () => {
    expect(isFirstOrder({ email: "a@example.com", orders: [order({ email: "a@example.com", status: "canceled" })] })).toBe(true)
  })
  it("the order being evaluated is excluded", () => {
    expect(isFirstOrder({ customerId: "cus_1", excludeOrderId: "o1", orders: [order({ customer_id: "cus_1" })] })).toBe(true)
  })
  it("an order of another customer with another email does not count", () => {
    expect(isFirstOrder({ customerId: "cus_1", email: "a@example.com", orders: [order({ customer_id: "cus_2", email: "b@example.com" })] })).toBe(true)
  })
})

describe("firstOrderShippingApplies (threshold)", () => {
  const base = { enabled: true, thresholdCents: 4900, firstOrder: true }
  it("applies at and above the threshold, not below", () => {
    expect(firstOrderShippingApplies({ ...base, itemSubtotalCents: 4900 })).toBe(true)
    expect(firstOrderShippingApplies({ ...base, itemSubtotalCents: 4899 })).toBe(false)
    expect(firstOrderShippingApplies({ ...base, itemSubtotalCents: 15_000 })).toBe(true)
  })
  it("never applies when off or for a returning buyer", () => {
    expect(firstOrderShippingApplies({ ...base, enabled: false, itemSubtotalCents: 9999 })).toBe(false)
    expect(firstOrderShippingApplies({ ...base, firstOrder: false, itemSubtotalCents: 9999 })).toBe(false)
  })
  it("a $2 threshold (the old production setting) means almost every first order", () => {
    expect(firstOrderShippingApplies({ ...base, thresholdCents: 200, itemSubtotalCents: 1500 })).toBe(true)
  })
})
