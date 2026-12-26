import { DEALS_MODULE } from "../../../../../modules/deals"
import { LOYALTY_MODULE } from "../../../../../modules/loyalty"
import { GET } from "../route"

const rules = async (services: Record<string, unknown>) => {
  const json = jest.fn()
  await GET({ scope: { resolve: (key: string) => services[key] } } as never, { json } as never)
  return json.mock.calls[0][0].rules
}
const deals = { getSettings: async () => ({ cashapp_fee_enabled: true, cashapp_fee_percent: 5, first_order_free_shipping_enabled: false }) }
const loyalty = (getSettings: () => Promise<unknown>) => ({ [DEALS_MODULE]: deals, [LOYALTY_MODULE]: { getSettings } })

it.each([true, false])("says whether the store uses store credit at all: %s", async (program_enabled) => {
  expect(await rules(loyalty(async () => ({ program_enabled, cashback_percent: 3 })))).toEqual({
    crypto_discount_percent: null, cashapp_fee_percent: 5, first_order_free_shipping: null, store_credit: program_enabled,
  })
})

it("lets the checkout ask for the credit itself when that cannot be read, and still names the fee", async () => {
  expect(await rules(loyalty(async () => { throw new Error("no connection") }))).toMatchObject({ cashapp_fee_percent: 5, store_credit: true })
  expect(await rules({ [DEALS_MODULE]: deals })).toMatchObject({ cashapp_fee_percent: 5, store_credit: true })
})
