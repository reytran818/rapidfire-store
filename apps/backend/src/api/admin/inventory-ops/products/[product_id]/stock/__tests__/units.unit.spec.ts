import { GET } from "../route"
import { loadProductStock } from "../../../../../../../lib/inventory/low-stock/run"
jest.mock("../../../../../../../lib/inventory/low-stock/run", () => ({ loadProductStock: jest.fn() }))
it("labels the gram display and raw half-gram size consumption separately", async () => {
  ;(loadProductStock as jest.Mock).mockResolvedValue({ default_threshold: 2, items: [{ stock_unit: "half_gram", unit: "g", available: 3.5, sizes: [{ required_quantity: 7, purchasable_units: 1 }] }] })
  const json = jest.fn()
  await GET({ scope: {}, params: { product_id: "prod_example" } } as never, { json } as never)
  expect(json.mock.calls[0][0].items[0]).toMatchObject({ unit: "g", available: 3.5, sizes: [{ required_quantity: 7, required_quantity_unit: "half_gram", purchasable_units: 1, purchasable_unit: "variant" }] })
})
