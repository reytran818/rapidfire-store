import { createSearchDb } from "../service-db"
import { loadRawProducts } from "../index-build"

it("retains the pricing service inside the index writer transaction", async () => {
  const raw = jest.fn(async () => ({ rows: [] }))
  const txRaw = jest.fn(async () => ({ rows: [] }))
  const calculatePrices = jest.fn(async () => [])
  const source = { raw, transaction: async (work: any) => work({ raw: txRaw }) }
  const scope = { resolve: (key: string) => key === "pricing" ? { calculatePrices } : source }
  const db = createSearchDb(scope as never)
  await db.transaction!(async (tx) => {
    await tx.raw("select 1")
    await tx.calculatePrices!({ id: ["set"] }, { context: { currency_code: "usd", quantity: 1 } })
  })
  expect(txRaw).toHaveBeenCalledWith("select 1", undefined)
  expect(raw).not.toHaveBeenCalled()
  expect(calculatePrices).toHaveBeenCalledWith({ id: ["set"] }, { context: { currency_code: "usd", quantity: 1 } })
})

it("refuses to publish guessed prices when a price set has no calculator", async () => {
  const db = { raw: async () => ({ rows: [{ id: "p", variants: [{ id: "v", title: "1g", price_set_id: "set", in_stock_channel_ids: [] }] }] }) }
  await expect(loadRawProducts(db)).rejects.toThrow(/pricing/i)
})
