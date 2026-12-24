import {
  ConvexOrder,
  ConvexPayment,
  ConvexUser,
  buildCustomerInternalData,
  buildCustomerMetadata,
  buildOrderInternalData,
  buildOrderPaymentMetadata,
  buildOrderShippingMetadata,
  redactPii,
  scrubCustomerMetadata,
  scrubOrderMetadata,
} from "../convex-export"

const STAFF_EMAIL = "staff.member@example.com"

const payment = {
  method: "cards",
  status: "completed",
  transactionId: "tx_1",
  paidAt: 1700000000000,
  updatedBy: STAFF_EMAIL,
  gatewayId: "gw_secret",
  paymentIntentId: "pi_secret",
  gateway: { id: "g1", paymentUrl: "https://pay.example/session", sessionId: "s1", status: "ok" },
  tx: { from: "0xpayer" },
} as unknown as ConvexPayment

describe("order metadata whitelist", () => {
  it("copies only customer-safe payment fields", () => {
    const out = buildOrderPaymentMetadata(payment)
    expect(Object.keys(out).sort()).toEqual(
      ["method", "paidAt", "paid_at_iso", "refunded_at_iso", "status", "transactionId"].sort()
    )
    expect(JSON.stringify(out)).not.toContain(STAFF_EMAIL)
    expect(JSON.stringify(out)).not.toContain("paymentUrl")
  })

  it("copies only whitelisted shipping fields", () => {
    const out = buildOrderShippingMetadata({
      method: "standard",
      carrier: "usps",
      trackingNumber: "T1",
      deliveredAt: 1,
      courierNote: "staff only",
    } as unknown as NonNullable<ConvexOrder["shipping"]>)
    expect(out).not.toHaveProperty("courierNote")
    expect(out).toMatchObject({ carrier: "usps", trackingNumber: "T1" })
  })

  it("keeps staff identities in the staff-only record, not in metadata", () => {
    const internal = buildOrderInternalData({
      _id: "o1",
      payment,
      courier: "courier_a",
      courierAccountId: "staff_account",
      internalNotes: "call back",
    } as unknown as ConvexOrder)
    expect(internal).toMatchObject({
      legacy_order_id: "o1",
      payment_updated_by: STAFF_EMAIL,
      courier_account_id: "staff_account",
      internal_notes: "call back",
    })
    // The live payment link is not exported anywhere.
    expect(JSON.stringify(internal)).not.toContain("paymentUrl")
  })

  it("scrubs legacy orders: strips staff fields, drops courier and internal, is idempotent", () => {
    const legacy = {
      legacy_order_id: "o1",
      legacy_source: "convex",
      legacy_payment: {
        method: "cards",
        status: "completed",
        updatedBy: STAFF_EMAIL,
        gateway: { paymentUrl: "x" },
        gatewayId: "g",
        tx: { from: "0x" },
        crypto_verification: null,
      },
      legacy_shipping: { method: "standard", staff_note: "x" },
      legacy_courier: { courier_id: "c", account_id: "a" },
      legacy_internal: { internal_notes: "n" },
      age_verification: { ok: true },
      customer_notes: "leave at door",
    }
    const first = scrubOrderMetadata(legacy)
    expect(first.changed).toBe(true)
    expect(first.metadata).not.toHaveProperty("legacy_courier")
    expect(first.metadata).not.toHaveProperty("legacy_internal")
    expect(first.metadata.legacy_payment).toEqual({ method: "cards", status: "completed" })
    expect(first.metadata.legacy_shipping).toEqual({ method: "standard" })
    expect(first.metadata.age_verification).toEqual({ ok: true })
    expect(first.metadata.customer_notes).toBe("leave at door")
    expect(JSON.stringify(first.metadata)).not.toContain(STAFF_EMAIL)
    expect(first.removed).toEqual(
      expect.arrayContaining([
        "legacy_courier",
        "legacy_internal",
        "legacy_payment.updatedBy",
        "legacy_payment.gateway",
        "legacy_payment.gatewayId",
        "legacy_payment.tx",
        "legacy_payment.crypto_verification",
        "legacy_shipping.staff_note",
      ])
    )
    expect(scrubOrderMetadata(first.metadata).changed).toBe(false)
  })

  it("leaves native orders alone", () => {
    const native = { age_verification: { ok: true }, legacy_courier: "kept: not an imported order" }
    const out = scrubOrderMetadata(native)
    expect(out.changed).toBe(false)
    expect(out.metadata).toEqual(native)
  })
})

describe("customer metadata whitelist", () => {
  const user = {
    _id: "u1",
    _creationTime: 1,
    email: "a@example.com",
    name: "A B",
    fid: "firebase-123",
    membershipTier: "plus",
    membershipContact: { mobilePhone: "x", emergencyContact: "y" },
    legalName: "A B",
  } as unknown as ConvexUser

  it("never puts the legacy firebase id or membership contact on the customer", () => {
    const metadata = buildCustomerMetadata(user)
    expect(metadata).not.toHaveProperty("legacy_fid")
    expect(metadata.membership).not.toHaveProperty("contact")
    expect(metadata).toMatchObject({ legacy_user_id: "u1", legal_name: "A B" })
    expect(buildCustomerInternalData(user)).toEqual({
      legacy_fid: "firebase-123",
      membership_contact: { mobilePhone: "x", emergencyContact: "y" },
    })
  })

  it("scrubs existing customers, hands back what must be kept staff-side, and is idempotent", () => {
    const existing = {
      legacy_user_id: "u1",
      legacy_fid: "firebase-123",
      legacy_source: "convex",
      membership: { tier: "plus", contact: { mobilePhone: "x" }, active_perks: [] },
      user_set_key: "kept",
    }
    const out = scrubCustomerMetadata(existing)
    expect(out.changed).toBe(true)
    expect(out.metadata).not.toHaveProperty("legacy_fid")
    expect(out.metadata.membership).toEqual({ tier: "plus", active_perks: [] })
    expect(out.metadata.user_set_key).toBe("kept")
    expect(out.internal).toEqual({ legacy_fid: "firebase-123", membership_contact: { mobilePhone: "x" } })
    expect(scrubCustomerMetadata(out.metadata).changed).toBe(false)
  })

  it("does not touch native customers", () => {
    expect(scrubCustomerMetadata({ theme: "dark" }).changed).toBe(false)
  })
})

describe("redactPii", () => {
  it("removes emails and constraint key values from error text", () => {
    const text = 'duplicate key: Key (email, has_account)=(someone@example.com, t) already exists; mail bob@x.io'
    const out = redactPii(text)
    expect(out).not.toContain("someone@example.com")
    expect(out).not.toContain("bob@x.io")
  })
})
