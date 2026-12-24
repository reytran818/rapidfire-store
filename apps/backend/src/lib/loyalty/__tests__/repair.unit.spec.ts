import { settleHolds } from "../redemption"

it("restores a canceled redemption behind 500 newer ledger rows, once", async () => {
  const ledger = Array.from({ length: 501 }, (_, i) => ({ id: `entry_${i}`, metadata: { order_id: `order_${i}` } }))
  let restored = false
  const service = {
    listLoyaltyHolds: async () => [],
    listLoyaltyLedgerEntries: async (_filters: unknown, { take, skip = 0 }: any) => ledger.slice(skip, skip + take),
    restoreRedemption: jest.fn(async (id: string) => {
      expect(id).toBe("order_500")
      const duplicate = restored
      restored = true
      return { duplicate, restored_cents: 3000 }
    }),
  }
  const graph = jest.fn(async ({ filters }: any) => ({ data: filters.id.includes("order_500") ? [{ id: "order_500", status: "canceled" }] : [] }))
  const scope = { resolve: (key: string) => ({ loyalty: service, query: { graph }, logger: { error: jest.fn() } })[key] } as any
  expect(await settleHolds(scope)).toMatchObject({ restored: 1 })
  expect(await settleHolds(scope)).toMatchObject({ restored: 0 })
  expect(service.restoreRedemption).toHaveBeenCalledTimes(2)
})


it("visits every active hold before changing statuses, without skipping the next page", async () => {
  const now = new Date("2026-10-11T12:00:00Z")
  const holds = Array.from({ length: 501 }, (_, i) => ({
    id: `hold_${i}`, cart_id: `cart_${i}`, account_id: "account_fixture",
    status: "active", updated_at: new Date("2026-10-01T12:00:00Z"),
  }))
  const service = {
    listLoyaltyHolds: async (_filters: unknown, { take, skip = 0 }: any) => holds.filter((hold) => hold.status === "active").slice(skip, skip + take),
    listLoyaltyLedgerEntries: async () => [],
    expireHold: jest.fn(async ({ id }: { id: string }, canExpire: () => Promise<boolean>) => {
      if (!await canExpire()) return false
      holds.find((hold) => hold.id === id)!.status = "released"
      return true
    }),
  }
  const scope = { resolve: (key: string) => ({ loyalty: service, query: { graph: async () => ({ data: [] }) }, logger: { error: jest.fn() } })[key] } as any
  expect(await settleHolds(scope, now)).toMatchObject({ released: 501 })
  expect(await settleHolds(scope, now)).toMatchObject({ released: 0 })
  expect(service.expireHold).toHaveBeenCalledTimes(501)
})
