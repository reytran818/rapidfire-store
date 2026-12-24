import { decorateCartTotals } from "@medusajs/framework/utils"
import { GET, POST } from "../../../api/admin/affiliates/orders/[order_id]/route"
import { createReferralForOrder } from "../referrals"
import { outstandingClawbackCents, recordPayout } from "../payouts"
import { FakeAffiliateService, fakeScope, makeOrder, paid } from "../../../modules/affiliate/__tests__/fakes"

it.each([false, true])("reverses every cent after all tax-inclusive lines are received, already paid: %s", async (alreadyPaid) => {
  const service = new FakeAffiliateService()
  service.settings.hold_days = 0
  const { affiliate, code } = service.seedAffiliate({ email: "affiliate@example.com" })
  service.attributions.create({ cart_id: "cart_1", code_id: code.id, code_key: code.code_key,
    first_seen_at: new Date("2026-09-25"), last_seen_at: new Date("2026-09-25") })
  const totals = decorateCartTotals({
    id: "order_1", currency_code: "usd",
    items: Array.from({ length: 20 }, (_, index) => ({
      id: `item_${String(index).padStart(2, "0")}`, unit_price: 10.90, quantity: 1,
      is_tax_inclusive: true, tax_lines: [{ rate: 10 }],
      adjustments: [{ amount: 0.06, is_tax_inclusive: true }],
      detail: { quantity: 1, return_received_quantity: 0 },
    })),
    shipping_methods: [{ id: "shipping_fixture", amount: 10, is_tax_inclusive: false, tax_lines: [], adjustments: [] }],
  } as any) as any
  const order = paid(makeOrder({ ...totals, email: "buyer@example.com" }))
  const scope = fakeScope(service, { [order.id]: order })
  await createReferralForOrder(scope, order.id)
  const referral = service.referrals.rows[0]
  expect(referral).toMatchObject({ basis_amount: 197.09, accrued_amount: 19.71, commission_amount: 19.71, status: "approved" })
  const payoutInput = { affiliateId: affiliate.id, referralIds: [referral.id], amount: 19.71,
    method: "manual", paidOn: new Date("2026-10-02"), createdBy: null }
  if (alreadyPaid) await recordPayout(scope, payoutInput)

  order.returns = [{ id: "return_fixture", items: order.items.map((item: any) => {
    item.detail.return_received_quantity = 1
    return { id: `return_${item.id}`, item_id: item.id, quantity: 1, received_quantity: 1 }
  }) }]
  let response: any
  const res = { json: (value: unknown) => { response = value } } as never
  const req = { scope, params: { order_id: order.id } } as never
  const ledgerBefore = JSON.stringify(service.ledger.rows)
  await GET(req, res)
  expect(response.referral).toMatchObject({ commission_amount: 19.71 })
  expect(JSON.stringify(service.ledger.rows)).toBe(ledgerBefore)
  await POST(req, res)
  expect(response.referral).toMatchObject({ commission_amount: 0, status: alreadyPaid ? "paid" : "reversed" })
  expect(referral.refunded_ratio).toBe(1)
  const ledger = JSON.stringify(service.ledger.rows)
  await POST(req, res)
  expect(JSON.stringify(service.ledger.rows)).toBe(ledger)
  await GET(req, res)
  expect(JSON.stringify(service.ledger.rows)).toBe(ledger)
  if (alreadyPaid) {
    expect(outstandingClawbackCents(referral as never)).toBe(1971)
  } else {
    await expect(recordPayout(scope, { ...payoutInput, amount: 0.01 })).rejects.toThrow(/approved/)
    expect(service.payouts.rows).toHaveLength(0)
    expect(service.ledger.rows.reduce((sum, row) => sum + Math.round(row.amount * 100), 0)).toBe(0)
  }
})
