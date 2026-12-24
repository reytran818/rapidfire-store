import { decorateCartTotals } from "@medusajs/framework/utils"
import { createReferralForOrder, reconcileReferral, recoverMissingReferrals } from "../referrals"
import { FakeAffiliateService, fakeScope, makeOrder } from "../../../modules/affiliate/__tests__/fakes"

const NOW = new Date("2026-10-02T12:00:00Z")

it.each([
  { received: 1, taxInclusive: false, unitPrice: 25, discount: 0, currentSubtotal: 75, basis: 100, accrual: 10, commission: 7.5 },
  { received: 1, taxInclusive: true, unitPrice: 27.5, discount: 22, currentSubtotal: 75, basis: 80, accrual: 8, commission: 6 },
  { received: 4, taxInclusive: false, unitPrice: 25, discount: 0, currentSubtotal: 0, basis: 100, accrual: 10, commission: 0 },
])("recovers original commission basis after receipt: $received units, tax inclusive $taxInclusive", async (fixture) => {
  const service = new FakeAffiliateService()
  service.settings.hold_days = 0
  const { code } = service.seedAffiliate()
  service.attributions.create({ cart_id: "cart_1", code_id: code.id, code_key: code.code_key,
    first_seen_at: new Date("2026-09-25"), last_seen_at: new Date("2026-09-25") })
  // Capture happened before receipt, while referral creation was delayed. These are Medusa's current totals.
  const totals = decorateCartTotals({
    id: "order_1", currency_code: "usd",
    items: [{ id: "item_fixture", unit_price: fixture.unitPrice, quantity: 4,
      is_tax_inclusive: fixture.taxInclusive, tax_lines: fixture.taxInclusive ? [{ rate: 10 }] : [],
      adjustments: [{ amount: fixture.discount, is_tax_inclusive: fixture.taxInclusive }],
      detail: { quantity: 4, return_received_quantity: fixture.received } }],
    shipping_methods: [{ id: "shipping_fixture", amount: 10, is_tax_inclusive: false, tax_lines: [], adjustments: [] }],
  } as any) as any
  expect(Number(totals.item_subtotal)).toBe(fixture.currentSubtotal)
  const order = makeOrder({ ...totals,
    payment_collections: [{ status: "completed", captured_amount: fixture.taxInclusive ? 98 : 110,
      refunded_amount: 0, payments: [{ captures: [{ created_at: "2026-10-01T12:05:00Z" }], refunds: [] }] }],
    returns: [{ id: "return_fixture", items: [{ id: "return_line", item_id: "item_fixture",
      quantity: fixture.received, received_quantity: fixture.received }] }],
  })
  const scope = fakeScope(service, { [order.id]: order })

  expect(await recoverMissingReferrals(scope, NOW)).toEqual({ checked: 1, recovered: 1 })
  const referral = service.referrals.rows[0]
  expect(referral).toMatchObject({ basis_amount: fixture.basis, accrued_amount: fixture.accrual,
    commission_amount: fixture.commission, status: fixture.commission ? "approved" : "reversed" })
  expect(service.ledger.rows.map((row) => [row.kind, row.amount])).toEqual([
    ["accrual", fixture.accrual], ["adjustment", fixture.commission - fixture.accrual],
  ])
  expect(await createReferralForOrder(scope, order.id)).toEqual({ outcome: "exists", referral_id: referral.id })
  expect(await recoverMissingReferrals(scope, NOW)).toEqual({ checked: 0, recovered: 0 })
  expect((await reconcileReferral(scope, referral.id, NOW))?.changed).toBe(false)
  expect(referral.commission_amount).toBe(fixture.commission)
  expect(service.ledger.rows).toHaveLength(2)
})
