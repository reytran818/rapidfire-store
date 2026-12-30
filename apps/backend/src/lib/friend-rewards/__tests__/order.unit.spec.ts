import { affiliateOwnsOrder, observeOrder } from "../order"
import { renderPointsReady } from "../../../modules/email/templates/points-ready"

const order = {
  id: "one", created_at: new Date(2), total: 55, item_subtotal: 50, currency_code: "usd", customer_id: "buyer",
  customer: { has_account: true }, cart: { id: "cart", completed_at: new Date(2), customer_id: "buyer", total: 55 }, metadata: { referral: "untrusted" },
  payment_collections: [{ captured_amount: 55, payments: [{ captures: [{ created_at: new Date(3) }] }] }],
}

it("requires a real account, a completed cart, full payment and an eligible non-imported first purchase", () => {
  expect(observeOrder(order, "buyer", false, null)).toMatchObject({ paidAt: new Date(3), eligible: true, remaining: 5000 })
  expect(observeOrder({ ...order, payment_collections: [] }, "buyer", false, null).paidAt).toBeNull()
  for (const patch of [{ customer_id: "other" }, { customer: { has_account: false } }, { cart: null }, { currency_code: "eur" }]) {
    expect(observeOrder({ ...order, ...patch }, "buyer", false, null).eligible).toBe(false)
  }
  expect(observeOrder(order, "buyer", true, null).affiliate).toBe(true)
})

it("pays only when the captured money covers what is owed, also after an edit up or down", () => {
  const paid = (patch: object) => observeOrder({ ...order, ...patch }, "buyer", false, null).paidAt
  expect(paid({})).toEqual(new Date(3))
  // Edit up: order now larger than the captured 55.
  expect(paid({ total: 80 })).toBeNull()
  // Edit down: the cart total still has to be covered.
  expect(paid({ total: 30 })).toEqual(new Date(3))
  expect(paid({ total: 30, payment_collections: [{ captured_amount: 30, payments: [{ captures: [{ created_at: new Date(3) }] }] }] })).toBeNull()
  // Unsure (no cart total): wait.
  expect(paid({ cart: { ...order.cart, total: null } })).toBeNull()
})

it("sends no buyer details and includes the marketing unsubscribe header", () => {
  const url = "https://example.com"
  const mail = renderPointsReady({ complianceFooter: "21+", supportEmail: null, storefrontUrl: url }, {
    postalAddress: "Example", preferencesUrl: null, unsubscribeUrl: url, oneClickUrl: url, reason: "Updates",
  })
  expect(mail.subject).toBe("Your points are ready")
  expect(mail.headers?.["List-Unsubscribe"]).toContain(url)
  expect(mail.text).not.toMatch(/order|friend/i)
})

it.each([[true, false], [false, true], [false, false]])("reserves attributed carts even before the affiliate subscriber runs (%s, %s)", async (cart, referral) => {
  const service = {
    listAffiliateCartAttributions: jest.fn(async () => cart ? [{}] : []),
    listAffiliateReferrals: jest.fn(async () => referral ? [{}] : []),
  }
  expect(await affiliateOwnsOrder({ resolve: () => service } as never, order)).toBe(cart || referral)
  expect(service.listAffiliateCartAttributions).toHaveBeenCalledWith({ cart_id: order.cart.id }, { take: 1 })
  if (!cart) expect(service.listAffiliateReferrals).toHaveBeenCalledWith({ order_id: order.id }, { take: 1 })
})

it("checks checkout ownership and completion independently of current order ownership", () => {
  for (const cart of [{ id: "cart", customer_id: "guest", completed_at: new Date() },
    { id: "cart", customer_id: "buyer", completed_at: null }]) {
    expect(observeOrder({ ...order, cart }, "buyer", false, null).eligible).toBe(false)
  }
})
