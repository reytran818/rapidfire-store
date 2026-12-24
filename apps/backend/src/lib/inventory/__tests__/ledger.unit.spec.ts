import { reconcileLevel } from "../ledger"
import { classifyChange } from "../reasons"
import { FakeLedger, KEY } from "./fake-store"

describe("classifyChange", () => {
  it("a new reservation with an order is an order being placed", () => {
    expect(classifyChange({ stocked: 0, reserved: 2 }, { created: [{ order_id: "order_1" }], removed: [] })).toEqual({
      reason: "order_reserved",
      order_id: "order_1",
    })
  })
  it("a reservation with no order is added by hand", () => {
    expect(classifyChange({ stocked: 0, reserved: 1 }, { created: [{ order_id: null }], removed: [] }).reason).toBe(
      "reservation_added"
    )
    expect(classifyChange({ stocked: 0, reserved: 1 }).reason).toBe("reservation_added")
  })
  it("a released reservation of a canceled order is a cancel; of a live order a plain release", () => {
    expect(
      classifyChange({ stocked: 0, reserved: -2 }, { created: [], removed: [{ order_id: "o", canceled: true }] })
    ).toEqual({ reason: "order_canceled", order_id: "o" })
    expect(
      classifyChange({ stocked: 0, reserved: -2 }, { created: [], removed: [{ order_id: "o", canceled: false }] }).reason
    ).toBe("reservation_released")
  })
  it("stock and reservation falling together with matching physical evidence is a fulfilment", () => {
    expect(
      classifyChange({ stocked: -2, reserved: -2 }, { created: [], removed: [{ order_id: "o", canceled: false }], fulfilled: [{ order_id: "o", quantity: 2 }] })
    ).toEqual({ reason: "order_fulfilled", order_id: "o" })
  })
  it.each([
    [{ stocked: -2, reserved: -2 }, { created: [], removed: [{ order_id: "canceled", canceled: true }] }],
    [{ stocked: -5, reserved: -2 }, { created: [], removed: [{ order_id: "live", canceled: false }] }],
    [{ stocked: -2, reserved: -2 }, { created: [], removed: [] }],
    [{ stocked: -2, reserved: -2 }, { created: [], removed: [{ order_id: null, canceled: false }] }],
    [{ stocked: -2, reserved: -2 }, { created: [], removed: [{ order_id: "live", canceled: false }] }],
    [{ stocked: 2, reserved: 2 }, { created: [{ order_id: "live" }], removed: [] }],
    [{ stocked: 5, reserved: 2 }, { created: [{ order_id: "live" }], removed: [] }],
  ])("does not infer a fulfillment from ambiguous stock changes %j", (deltas, attribution) => {
    expect(classifyChange(deltas, attribution).reason).toBe("mixed")
  })
  it("a canceled fulfilment returns stock and reserves it again for the order", () => {
    expect(classifyChange({ stocked: 1, reserved: 1 }, { created: [{ order_id: "o" }], removed: [], fulfillmentCanceled: [{ order_id: "o", quantity: 1 }] })).toEqual({
      reason: "fulfillment_canceled",
      order_id: "o",
    })
  })
  it("a bare stock change with nobody to blame is unattributed; mixed changes are mixed", () => {
    expect(classifyChange({ stocked: 5, reserved: 0 }).reason).toBe("unattributed")
    expect(classifyChange({ stocked: 5, reserved: 2 }).reason).toBe("mixed")
  })
})

describe("reconcileLevel", () => {
  it("writes a starting row the first time and nothing when nothing changed", async () => {
    const f = new FakeLedger()
    f.setLevel(KEY, { stocked: 10, reserved: 1 })
    const first = await reconcileLevel(f.store, KEY)
    expect(first).toHaveLength(1)
    expect(first[0]).toMatchObject({ reason: "baseline", stocked_before: 10, stocked_after: 10, reserved_after: 1 })
    expect(await reconcileLevel(f.store, KEY)).toEqual([])
    expect(f.rows).toHaveLength(1)
  })

  it("records before and after, chained, with the reason and actor given", async () => {
    const f = new FakeLedger()
    f.setLevel(KEY, { stocked: 10, reserved: 0 })
    await reconcileLevel(f.store, KEY)
    f.setLevel(KEY, { stocked: 14, reserved: 0 })
    const [row] = await reconcileLevel(f.store, KEY, { reason: "staff_edit", actor_id: "user_1" })
    expect(row).toMatchObject({ stocked_before: 10, stocked_after: 14, reason: "staff_edit", actor_id: "user_1" })
    f.setLevel(KEY, { stocked: 12, reserved: 0 })
    await reconcileLevel(f.store, KEY, { reason: "restock_import", import_id: "stkimp_1" })
    const rows = f.rowsOf(KEY)
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i].stocked_before).toBe(rows[i - 1].stocked_after)
      expect(rows[i].reserved_before).toBe(rows[i - 1].reserved_after)
    }
    expect(rows.at(-1)?.import_id).toBe("stkimp_1")
  })

  it("infers an order reservation and its order from the reservation facts", async () => {
    const f = new FakeLedger()
    f.setLevel(KEY, { stocked: 10, reserved: 0 })
    await reconcileLevel(f.store, KEY)
    f.setLevel(KEY, { stocked: 10, reserved: 3 })
    f.attribution = { created: [{ order_id: "order_9" }], removed: [] }
    const [row] = await reconcileLevel(f.store, KEY)
    expect(row).toMatchObject({ reason: "order_reserved", order_id: "order_9", reserved_before: 0, reserved_after: 3 })
  })

  it("an edit made by a known user with no stated reason is a staff edit", async () => {
    const f = new FakeLedger()
    f.setLevel(KEY, { stocked: 10, reserved: 0 })
    await reconcileLevel(f.store, KEY)
    f.setLevel(KEY, { stocked: 7, reserved: 0 })
    const [row] = await reconcileLevel(f.store, KEY, { actor_id: "user_2" })
    expect(row.reason).toBe("staff_edit")
  })

  it("uses the state a tool read before writing as the starting point when no row exists", async () => {
    const f = new FakeLedger()
    f.setLevel(KEY, { stocked: 15, reserved: 0 })
    const rows = await reconcileLevel(f.store, KEY, {
      reason: "restock_import",
      assumed_before: { stocked: 10, reserved: 0 },
      import_id: "stkimp_2",
    })
    expect(rows.map((r) => r.reason)).toEqual(["baseline", "restock_import"])
    expect(rows[1]).toMatchObject({ stocked_before: 10, stocked_after: 15 })
  })

  it("a level created by an event is 0 -> now, not a baseline", async () => {
    const f = new FakeLedger()
    f.setLevel(KEY, { stocked: 4, reserved: 0 })
    const rows = await reconcileLevel(f.store, KEY, { created: true })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ reason: "level_created", stocked_before: 0, stocked_after: 4 })
  })

  it("records a removed level once", async () => {
    const f = new FakeLedger()
    f.setLevel(KEY, { stocked: 4, reserved: 0 })
    await reconcileLevel(f.store, KEY)
    f.setLevel(KEY, null)
    const rows = await reconcileLevel(f.store, KEY)
    expect(rows[0]).toMatchObject({ reason: "level_removed", stocked_before: 4, stocked_after: 0 })
    expect(await reconcileLevel(f.store, KEY)).toEqual([])
  })

  it("replayed events never double count", async () => {
    const f = new FakeLedger()
    f.setLevel(KEY, { stocked: 10, reserved: 0 })
    await reconcileLevel(f.store, KEY)
    f.setLevel(KEY, { stocked: 8, reserved: 0 })
    await Promise.all([reconcileLevel(f.store, KEY, { reason: "staff_edit" }), reconcileLevel(f.store, KEY)])
    expect(f.rowsOf(KEY)).toHaveLength(2)
  })
})

describe("a ledger row per kind of stock event", () => {
  const start = async () => {
    const f = new FakeLedger()
    f.setLevel(KEY, { stocked: 10, reserved: 0 })
    await reconcileLevel(f.store, KEY)
    return f
  }

  it("order placed: a reservation appears, linked to its order", async () => {
    const f = await start()
    f.setLevel(KEY, { stocked: 10, reserved: 2 })
    f.attribution = { created: [{ order_id: "order_1" }], removed: [] }
    const [row] = await reconcileLevel(f.store, KEY)
    expect(row).toMatchObject({ reason: "order_reserved", order_id: "order_1", stocked_after: 10, reserved_after: 2 })
  })

  it("order fulfilled: stock and reservation fall together", async () => {
    const f = await start()
    f.setLevel(KEY, { stocked: 10, reserved: 2 })
    await reconcileLevel(f.store, KEY, { reason: "order_reserved", order_id: "order_1" })
    f.setLevel(KEY, { stocked: 8, reserved: 0 })
    f.attribution = { created: [], removed: [{ order_id: "order_1", canceled: false }], fulfilled: [{ order_id: "order_1", quantity: 2 }] }
    const [row] = await reconcileLevel(f.store, KEY, { actor_id: "user_9" })
    expect(row).toMatchObject({ metadata: { attribution_inferred: true }, reason: "order_fulfilled", order_id: "order_1", actor_id: "user_9", stocked_before: 10, stocked_after: 8, reserved_before: 2, reserved_after: 0 })
  })

  it("order canceled: the reservation is released, stock unchanged", async () => {
    const f = await start()
    f.setLevel(KEY, { stocked: 10, reserved: 3 })
    await reconcileLevel(f.store, KEY, { reason: "order_reserved", order_id: "order_2" })
    f.setLevel(KEY, { stocked: 10, reserved: 0 })
    f.attribution = { created: [], removed: [{ order_id: "order_2", canceled: true }] }
    const [row] = await reconcileLevel(f.store, KEY)
    expect(row).toMatchObject({ reason: "order_canceled", order_id: "order_2", reserved_before: 3, reserved_after: 0 })
  })

  it("return received: stock goes up for the order, as told by the return handler", async () => {
    const f = await start()
    f.setLevel(KEY, { stocked: 11, reserved: 0 })
    const [row] = await reconcileLevel(f.store, KEY, { reason: "return_restock", order_id: "order_3", ref: "return_1" })
    expect(row).toMatchObject({ reason: "return_restock", order_id: "order_3", ref: "return_1", stocked_after: 11 })
  })

  it.each(["order_fulfilled", "order_canceled", "fulfillment_canceled", "return_restock"] as const)("marks an explicit %s reason as inferred when reconciling a physical delta", async (reason) => {
    const f = await start()
    f.setLevel(KEY, { stocked: 12, reserved: 0 })
    const [row] = await reconcileLevel(f.store, KEY, {
      reason, actor_id: "staff", metadata: { stock_unit: "half_gram", attribution_inferred: false },
    })
    expect(row.metadata).toEqual({ stock_unit: "half_gram", attribution_inferred: true })
  })

  it("a manual reservation and its release", async () => {
    const f = await start()
    f.setLevel(KEY, { stocked: 10, reserved: 1 })
    f.attribution = { created: [{ order_id: null }], removed: [] }
    expect((await reconcileLevel(f.store, KEY, { actor_id: "u" }))[0].reason).toBe("reservation_added")
    f.setLevel(KEY, { stocked: 10, reserved: 0 })
    f.attribution = { created: [], removed: [{ order_id: null, canceled: false }] }
    expect((await reconcileLevel(f.store, KEY, { actor_id: "u" }))[0].reason).toBe("reservation_released")
  })

  it("restock file then undo keeps every row chained", async () => {
    const f = await start()
    f.setLevel(KEY, { stocked: 15, reserved: 0 })
    await reconcileLevel(f.store, KEY, { reason: "restock_import", import_id: "stkimp_1", actor_id: "u" })
    f.setLevel(KEY, { stocked: 10, reserved: 0 })
    await reconcileLevel(f.store, KEY, { reason: "restock_rollback", import_id: "stkimp_1", actor_id: "u" })
    const rows = f.rowsOf(KEY)
    expect(rows.map((r) => r.reason)).toEqual(["baseline", "restock_import", "restock_rollback"])
    expect(rows.map((r) => [r.stocked_before, r.stocked_after])).toEqual([[10, 10], [10, 15], [15, 10]])
  })

  it("a change nobody explained is recorded as unattributed (the periodic check)", async () => {
    const f = await start()
    f.setLevel(KEY, { stocked: 3, reserved: 0 })
    const [row] = await reconcileLevel(f.store, KEY, { source: "job" })
    expect(row).toMatchObject({ reason: "unattributed", source: "job", stocked_before: 10, stocked_after: 3, actor_id: null })
  })
})
