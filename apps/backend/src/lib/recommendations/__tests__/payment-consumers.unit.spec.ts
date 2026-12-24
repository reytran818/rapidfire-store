import { buildForecast } from "../../forecasting/build"
import { historyStarter, input, inventory, order, product } from "../../forecasting/__tests__/fixtures"
import { aggregateHistory } from "../buy-again"
import { NOW, row, snapshotOf } from "./fixtures"

it("preserves existing forecast demand without using its completed flags as recommendation purchase evidence", () => {
  const orders = [
    order([{ variant: "A_v1", product: "A", qty: 2 }], { daysAgo: 10, paid: "native" }),
    order([{ variant: "A_v1", product: "A", qty: 3 }], { daysAgo: 12, paid: "legacy" }),
  ]
  const forecast = buildForecast(input({
    products: [product("A")], inventory: [inventory("A_item", 50)], orders: [historyStarter(), ...orders],
  }))
  expect(forecast.items[0].units_sold).toBe(5)
  expect(forecast.summary.history.paid_orders).toBe(2)

  const snapshot = snapshotOf([row("A")], orders)
  expect(snapshot.paid_order_count).toBe(0)
  expect(aggregateHistory(orders, snapshot, NOW)).toEqual([])
})
