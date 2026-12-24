import { isTesterOrder, loadTesterFilter } from "../notes"

function page(rows: Array<Record<string, any>>, filter: { id?: { $gt: string } }, config: { skip?: number; take: number }) {
  return rows.filter((row) => !filter.id || row.id > filter.id.$gt)
    .slice(config.skip ?? 0, (config.skip ?? 0) + config.take)
}

function scopeWith(options: { staffFails?: boolean; loyaltyFails?: boolean; accounts?: Array<Record<string, any>> } = {}) {
  return {
    resolve: (key: string) => {
      if (key === "staff" && !options.staffFails) return {
        listStaffFlags: async ({ target_type }: { target_type: string }) => [{ target_id: target_type === "customer" ? "staff_customer" : "staff_order" }],
      }
      if (key === "loyalty" && !options.loyaltyFails) return {
        listLoyaltyAccounts: async (filter: { id?: { $gt: string } }, config: { skip?: number; take: number }) =>
          page((options.accounts ?? []).map((row, index) => ({ ...row, id: `account_${String(index).padStart(6, "0")}` })), filter, config),
      }
      throw new Error("not registered")
    },
  }
}

const imported = { customer_id: "imported_customer", metadata: { legacy_internal: { is_tester: true } } }

it("unions staff customer flags, order flags and imported loyalty testers", async () => {
  const filter = await loadTesterFilter(scopeWith({ accounts: [imported] }) as never)
  expect([...filter.customerIds].sort()).toEqual(["imported_customer", "staff_customer"])
  expect([...filter.orderIds]).toEqual(["staff_order"])
  expect(isTesterOrder({ id: "regular_order", customer_id: "imported_customer" }, filter)).toBe(true)
  expect(isTesterOrder({ id: "regular_order", customer_id: "regular_customer" }, filter)).toBe(false)
})

it.each(["staff", "loyalty"])("rejects incomplete exclusions when %s is unavailable", async (source) => {
  await expect(loadTesterFilter(scopeWith({ staffFails: source === "staff", loyaltyFails: source === "loyalty", accounts: [imported] }) as never)).rejects.toThrow("not registered")
})

it.each(["customer", "order"])("reads all %s flags beyond 5,000 with stable ordering", async (targetType) => {
  const flags = Array.from({ length: 5001 }, (_, index) => ({ id: `flag_${String(index).padStart(6, "0")}`, target_id: `tester_${index}` }))
  const listStaffFlags = jest.fn(async (filter, config) => {
    expect(config.order).toEqual({ id: "ASC" })
    const rows = filter.target_type === targetType ? flags : []
    return page(rows, filter, config)
  })
  const scope = { resolve: (key: string) => key === "staff" ? { listStaffFlags } : { listLoyaltyAccounts: async () => [] } }
  const filter = await loadTesterFilter(scope as never)
  const ids = targetType === "customer" ? filter.customerIds : filter.orderIds
  expect(ids.size).toBe(5001)
  expect(ids.has("tester_5000")).toBe(true)
  expect(listStaffFlags.mock.calls.filter(([filter]) => filter.target_type === targetType).length).toBeGreaterThan(1)
})

it("uses stable ordering for imported accounts, including an exact full page", async () => {
  const accounts = Array.from({ length: 1000 }, (_, index) => ({ ...imported, id: `account_${String(index).padStart(6, "0")}`, customer_id: `tester_${index}` }))
  const listLoyaltyAccounts = jest.fn(async (filter, config) => {
    expect(config.order).toEqual({ id: "ASC" })
    return page(accounts, filter, config)
  })
  const scope = { resolve: (key: string) => key === "loyalty" ? { listLoyaltyAccounts } : { listStaffFlags: async () => [] } }
  const filter = await loadTesterFilter(scope as never)
  expect(filter.customerIds.size).toBe(1000)
  expect(listLoyaltyAccounts).toHaveBeenCalledTimes(2)
})

it("reads imported tester IDs beyond the first page and only trusts legacy_internal", async () => {
  const regular = Array.from({ length: 1000 }, (_, index) => ({ customer_id: `regular_${index}`, metadata: { is_tester: true, legacy_internal: { is_tester: false } } }))
  const filter = await loadTesterFilter(scopeWith({ accounts: [...regular, imported, { customer_id: "text_flag", metadata: { legacy_internal: { is_tester: "true" } } }] }) as never)
  expect([...filter.customerIds].sort()).toEqual(["imported_customer", "staff_customer", "text_flag"])
})

// Mutate after taking the first page, as clearing a flag deletes its row.
it.each(["customer", "order", "loyalty"].flatMap((source) => [0, 500, 999].map((deletedIndex) => ({ source, deletedIndex }))))("keeps the unchanged final $source tester when already-read row $deletedIndex is deleted", async ({ source, deletedIndex }) => {
  const rows = Array.from({ length: 1001 }, (_, index) => ({
    id: `row_${String(index).padStart(6, "0")}`,
    target_id: `tester_${index}`,
    customer_id: `tester_${index}`,
    metadata: { legacy_internal: { is_tester: true } },
  }))
  let calls = 0
  const read = async (filter: { id?: { $gt: string } }, config: { skip?: number; take: number }) => {
    expect(config).toMatchObject({ order: { id: "ASC" }, select: expect.arrayContaining(["id"]) })
    const result = page(rows, filter, config)
    if (++calls === 1) rows.splice(deletedIndex, 1)
    return result
  }
  const scope = { resolve: (key: string) => key === "staff" ? {
    listStaffFlags: async (filter: { target_type: string; id?: { $gt: string } }, config: { skip?: number; take: number }) =>
      filter.target_type === source ? read(filter, config) : [],
  } : { listLoyaltyAccounts: source === "loyalty" ? read : async () => [] } }
  const filter = await loadTesterFilter(scope as never)
  expect(isTesterOrder({ id: "tester_1000", customer_id: "tester_1000" }, filter)).toBe(true)
  expect(calls).toBe(2)
})
