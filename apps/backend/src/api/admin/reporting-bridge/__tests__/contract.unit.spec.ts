import { z } from "@medusajs/framework/zod"
import { clearFactsCache } from "../../../../lib/reports/facts"
import { GET } from "../totals/route"

// Consumer contract, deliberately independent of the producer's inferred types.
const money = z.string().regex(/^\d+\.\d{2}$/)
const period = { start: "2026-10-10T07:00:00.000Z", end: "2026-10-11T07:00:00.000Z" }
const consumerSchema = z.object({
  source: z.literal("rapidfire-medusa"),
  timezone: z.literal("America/Los_Angeles"),
  period: z.object({ start: z.string().datetime(), end: z.string().datetime() }).strict(),
  currency: z.literal("USD"),
  orders: z.number().int().nonnegative(),
  gross: money,
  refunds: money,
  net: money,
}).strict()

afterEach(clearFactsCache)

it.each([
  [[], { orders: 0, gross: "0.00", refunds: "0.00", net: "0.00" }],
  [[{ total: "0.03", refunded: "0.01" }], { orders: 1, gross: "0.03", refunds: "0.01", net: "0.02" }],
  [[{ total: "30.03", refunded: "1.01" }], { orders: 1, gross: "30.03", refunds: "1.01", net: "29.02" }],
  [[{ total: "1", refunded: "2" }], { orders: 1, gross: "1.00", refunds: "1.00", net: "0.00" }],
])("matches the strict consumer schema without personal or individual order fields: %j", async (amounts, expected) => {
  const raw = jest.fn(async () => ({ rows: amounts.map((amount) => ({
    id: "order_fixture", display_id: 1, created_at: "2026-10-10T20:00:00Z",
    status: "pending", collection_paid: true, ...amount,
    // Synthetic canaries: fields available internally must never reach this consumer.
    customer_id: "cus_fixture", email: "fixture@example.com", phone: "synthetic-phone",
    shipping_address: { address_1: "synthetic-address" },
    metadata: { private_note: "synthetic-note" },
  })) }))
  const scope = { resolve: (key: string) => {
    if (key === "__pg_connection__") return { raw }
    if (key === "staff") return { listStaffFlags: async () => [] }
    if (key === "loyalty") return { listLoyaltyAccounts: async () => [] }
    throw new Error("Unexpected dependency")
  } }
  const json = jest.fn()
  await GET({ query: period, scope } as never, { json } as never)
  expect(json).toHaveBeenCalledTimes(1)
  const payload = json.mock.calls[0][0]
  expect(consumerSchema.parse(payload)).toEqual({
    source: "rapidfire-medusa", timezone: "America/Los_Angeles", period, currency: "USD", ...expected,
  })
  expect(JSON.stringify(payload)).not.toMatch(/fixture|synthetic/)
})

it.each([
  { fields: "*" }, { fields: "email,customer_id,shipping_address" }, { expand: "customer" },
  { include: "orders" }, { customer_id: "cus_fixture" }, { email: "fixture@example.com" },
  { confirm_pii: "true" }, { metadata: { private_note: true } },
])("refuses personal-data selectors before resolving any facts: %j", async (selector) => {
  const resolve = jest.fn(() => { throw new Error("Must not resolve facts") })
  const json = jest.fn()
  await expect(GET({ query: { ...period, ...selector }, scope: { resolve } } as never, { json } as never))
    .rejects.toMatchObject({ type: "invalid_data" })
  expect(resolve).not.toHaveBeenCalled()
  expect(json).not.toHaveBeenCalled()
})
