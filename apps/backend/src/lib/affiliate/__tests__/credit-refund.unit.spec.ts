import { createReferralForOrder, reconcileReferral } from "../referrals"
import { FakeAffiliateService, fakeScope, makeOrder, paid } from "../../../modules/affiliate/__tests__/fakes"

it.each([true, false])("requires item allocation when captured cash is fully refunded but redeemed credit remains, allocated: %s", async (allocated) => {
  const service = new FakeAffiliateService()
  service.settings.hold_days = 0
  const { code } = service.seedAffiliate()
  service.attributions.create({ cart_id: "cart_1", code_id: code.id, code_key: code.code_key,
    first_seen_at: new Date("2026-09-25"), last_seen_at: new Date("2026-09-25") })
  const order = paid(makeOrder({ item_subtotal: 100, shipping_total: 0, total: 50,
    items: [{ id: "item_fixture", unit_price: 100, is_tax_inclusive: false, detail: { quantity: 1 } }],
    credit_lines: [{ reference: "store-credit", amount: 50 }],
  }), "2026-10-01T12:05:00Z")
  const scope = fakeScope(service, { [order.id]: order })
  await createReferralForOrder(scope, order.id)
  const referral = service.referrals.rows[0]
  expect(referral.commission_amount).toBe(10)
  order.payment_collections[0].refunded_amount = 50
  order.payment_collections[0].payments[0].refunds = [{ id: "refund_fixture", amount: 50,
    ...(allocated ? { metadata: { rewards_allocation: { items_cents: 5000, shipping_cents: 0, tax_cents: 0, return_links: [] } } } : {}),
  }]
  if (allocated) {
    await reconcileReferral(scope, referral.id)
    expect(referral.commission_amount).toBe(5)
  } else {
    await expect(reconcileReferral(scope, referral.id)).rejects.toThrow(/allocation/i)
    expect(referral.commission_amount).toBe(10)
  }
})
