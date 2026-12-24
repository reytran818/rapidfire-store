import { POST } from "../propose-matches/route"
import { listAwaitingCashApp } from "../../../../../modules/cashapp-payment/lib/views"

jest.mock("../../../../../modules/cashapp-payment/lib/views", () => ({ listAwaitingCashApp: jest.fn() }))
jest.mock("../../../../../modules/cashapp-payment/lib/config", () => ({ loadCashAppConfig: () => ({}) }))

const awaiting = { payment_id: "pay_1", order_id: "order_1", display_id: 1, status: "awaiting_payment", reference: "RF-7K2Q", amount_cents: 5498 }

it.each([
  ["+$54.98 RF-7K2Q", "exact", ["pay_1"]],
  ["+$54.98 RF-ABCD", "unknown_reference", []],
  ["+$54.98 +$54.98 RF-7K2Q", "multiple_amounts", []],
  ["-$54.98 RF-7K2Q", "ambiguous", []],
  ["+$54.98 RF-7K2Q RF-9XMA", "ambiguous", []],
])("runs the real matching parser through POST propose-matches for %s", async (statement, match, ids) => {
  jest.mocked(listAwaitingCashApp).mockResolvedValue([awaiting] as never)
  const res = { json: jest.fn() }
  await POST({ scope: {}, body: { statement } } as never, res as never)
  const proposal = res.json.mock.calls[0][0].proposals[0]
  expect(proposal.payment_ids).toEqual(ids)
  if (ids.length || match !== "ambiguous") expect(proposal.match).toBe(match)
})

it("does not propose a closed payment or a duplicated awaiting reference through the route", async () => {
  for (const rows of [[{ ...awaiting, status: "captured" }], [awaiting, { ...awaiting, payment_id: "pay_2" }]]) {
    jest.mocked(listAwaitingCashApp).mockResolvedValue(rows as never)
    const res = { json: jest.fn() }
    await POST({ scope: {}, body: { statement: "+$54.98 RF-7K2Q" } } as never, res as never)
    expect(res.json.mock.calls[0][0].proposals[0].payment_ids).toEqual([])
  }
})
