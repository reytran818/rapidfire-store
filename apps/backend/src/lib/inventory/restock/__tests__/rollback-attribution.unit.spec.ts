import type { PGlite } from "@electric-sql/pglite"
import { newPGlite, PGLITE_TIMEOUT_MS } from "../../../__tests__/pglite"
import { createMedusaContainer } from "@medusajs/framework/utils"
import { POST } from "../../../../api/admin/inventory-ops/restock/[id]/rollback/route"
import { settleItems } from "../../settle"
import type { KnexLike } from "../../ledger-store"

// Cost bookkeeping is outside these stock regressions. Reconciliation, its SQL
// attribution adapter, classifier and undo planner all run their real code.
jest.mock("../../../costing/store", () => ({ undoReceipts: async () => ({ undone: 0, kept: [] }) }))

describe("undo with pending ledger attribution", () => {
  let sql: PGlite
  let db: KnexLike
  let scope: any
  let locked = false
  let savepoint = 0
  let depth = 0

  // Only the boot gets the PGlite limit; the setup after it keeps its own.
  beforeAll(async () => {
    sql = await newPGlite()
  }, PGLITE_TIMEOUT_MS)
  beforeAll(async () => {
    await sql.exec(`
      create table inventory_item (id text, sku text, title text);
      create table inventory_level (inventory_item_id text, location_id text, stocked_quantity numeric, reserved_quantity numeric, deleted_at timestamptz);
      create table inventory_movement (
        id text, inventory_item_id text, location_id text, sku text, item_title text, reason text, source text,
        stocked_before numeric, stocked_after numeric, reserved_before numeric, reserved_after numeric,
        actor_id text, order_id text, import_id text, ref text, note text, metadata jsonb,
        created_at timestamptz, updated_at timestamptz
      );
      create table stock_import (id text, status text, location_id text, preview jsonb, applied jsonb, rollback jsonb,
        deleted_at timestamptz, updated_at timestamptz, rolled_back_by text, rolled_back_at timestamptz);
      create table reservation_item (id text, inventory_item_id text, location_id text, line_item_id text,
        created_at timestamptz, updated_at timestamptz, deleted_at timestamptz, quantity numeric);
      create table "order" (id text, status text, canceled_at timestamptz);
      create table order_item (order_id text, item_id text);
      create table order_line_item (id text, variant_id text);
      create table product_variant (id text, manage_inventory boolean, deleted_at timestamptz);
      create table product_variant_inventory_item (variant_id text, inventory_item_id text, required_quantity numeric, deleted_at timestamptz);
      create table fulfillment (id text, location_id text, canceled_at timestamptz, deleted_at timestamptz);
      create table fulfillment_item (fulfillment_id text, line_item_id text, inventory_item_id text, quantity numeric, deleted_at timestamptz);
      create table "return" (id text, order_id text, location_id text, status text, canceled_at timestamptz, deleted_at timestamptz);
      create table order_change (id text, return_id text, order_id text, status text, confirmed_at timestamptz, deleted_at timestamptz, metadata jsonb);
      create table order_change_action (id text, order_change_id text, action text, details jsonb, applied boolean, deleted_at timestamptz, reference_id text);
    `)
    db = {
      raw: (statement, bindings = []) => {
        let n = 0
        return sql.query(statement.replace(/\?/g, () => `$${++n}`), [...bindings])
      },
      transaction: async (fn) => {
        const name = `ledger_${savepoint++}`
        const nested = depth++ > 0
        await sql.exec(nested ? `savepoint ${name}` : "begin")
        try {
          const result = await fn(db)
          await sql.exec(nested ? `release savepoint ${name}` : "commit")
          return result
        } catch (error) {
          await sql.exec(nested ? `rollback to savepoint ${name}` : "rollback")
          throw error
        } finally { depth-- }
      },
    }
    const inventory = {
      __container__: { baseRepository: { transaction: async (fn: any) =>
        db.transaction(async () => fn({ getTransactionContext: () => db, flush: async () => undefined })) } },
      adjustInventory: async (item: string, location: string, delta: number) => {
        expect(locked).toBe(true)
        await db.raw("update inventory_level set stocked_quantity = stocked_quantity + ? where inventory_item_id = ? and location_id = ?", [delta, item, location])
      },
    }
    const services: Record<string, unknown> = {
      __pg_connection__: db,
      inventory,
      inventoryLedger: { retrieveStockImport: async () => (await db.raw("select * from stock_import where id = 'import'")).rows[0] },
      locking: { execute: async (_keys: string[], fn: () => Promise<unknown>) => {
        locked = true
        try { return await fn() } finally { locked = false }
      } },
    }
    scope = createMedusaContainer()
    for (const [key, value] of Object.entries(services)) scope.register(key, { resolve: () => value })
  }, 300_000)

  afterAll(async () => { await sql?.close() }, 120_000)

  beforeEach(async () => {
    await sql.exec(`
      truncate inventory_item, inventory_level, inventory_movement, stock_import,
        reservation_item, "order", order_item, order_line_item, product_variant,
        product_variant_inventory_item, "return", order_change, order_change_action, fulfillment, fulfillment_item;
      insert into inventory_item values ('pool', 'stock-pool', 'Stock');
      insert into inventory_level values ('pool', 'warehouse', 10, 0, null);
      insert into order_line_item values ('line', 'variant');
      insert into product_variant values ('variant', true, null);
      insert into product_variant_inventory_item values ('variant', 'pool', 2, null);
    `)
  })

  async function applied(before: number, delta: number, reserved = 0) {
    await db.raw("update inventory_level set stocked_quantity = ?, reserved_quantity = ?", [before + delta, reserved])
    const change = { inventory_item_id: "pool", location_id: "warehouse", sku: "stock-pool", label: "Stock", before, after: before + delta, delta, rows: [2] }
    await db.raw(`insert into stock_import (id, status, location_id, preview, applied) values ('import', 'applied', 'warehouse', '{}', ?::jsonb)`, [JSON.stringify({ changes: [change] })])
    await settleItems(scope, ["pool"], { reason: delta > 0 ? "restock_import" : "stock_removed", import_id: "import", assumed_before: { stocked: before, reserved } })
    // Fix the evidence boundary without collapsing baseline and import into a
    // timestamp tie: lastMovement breaks ties by ID, whose suffix is random.
    await sql.exec(`update inventory_movement set created_at = case when reason = 'baseline'
      then '2025-12-31 23:59:59.999999+00'::timestamptz else '2026-01-01 00:00:00+00'::timestamptz end`)
  }

  async function received(quantity = 1, completed = true) {
    await sql.exec(`
      insert into "return" values ('return', 'order', 'warehouse', 'received', null, null);
      insert into order_change values ('change', 'return', 'order', 'confirmed', '2026-01-02', null, null);
    `)
    await db.raw(`insert into order_change_action values ('action', 'change', 'RECEIVE_RETURN_ITEM', ?::jsonb, true, null, null)`, [JSON.stringify({ reference_id: "line", quantity })])
    if (completed) await db.raw("update order_change set metadata = ?::jsonb where id = 'change'", [JSON.stringify({ inventory_receipt: { levels: [
      { inventory_item_id: "pool", location_id: "warehouse", stocked: 17, quantity: quantity * 2 },
    ] } })])
  }

  const undo = async () => {
    let result: any
    await POST({ scope, params: { id: "import" } } as any, { json: (body: unknown) => { result = body } } as any)
    return result
  }
  const stock = async () => Number((await db.raw("select stocked_quantity from inventory_level")).rows[0].stocked_quantity)
  const movements = async () => (await db.raw("select reason, stocked_before::int, stocked_after::int from inventory_movement order by created_at, id")).rows

  it.each([
    { direction: "fulfillment", adjusted: 18, reserved: 2, recounted: 11, finalReserved: 0 },
    { direction: "cancellation", adjusted: 22, reserved: 0, recounted: 19, finalReserved: 2 },
  ].flatMap((sequence) => [
    { ...sequence, writer: "undo" },
    { ...sequence, writer: "event" },
    { ...sequence, writer: "job" },
    { ...sequence, writer: "actor" },
  ]))("preserves a recount after an import between $direction adjustment and confirmation with $writer reconciling first", async ({ direction, adjusted, reserved, recounted, finalReserved, writer }) => {
    const canceled = direction === "cancellation"
    await sql.exec(`
      insert into "order" values ('order', 'pending', null);
      insert into order_item values ('order', 'line');
      insert into fulfillment values ('fulfillment', 'warehouse', null, null);
      insert into fulfillment_item values ('fulfillment', 'line', 'pool', 2, null);
      insert into order_change values ('fulfillment-change', null, 'order', 'requested', null, null, null);
      insert into order_change_action values ('action', 'fulfillment-change', '${canceled ? "CANCEL_ITEM_FULFILLMENT" : "FULFILL_ITEM"}',
        '{"reference_id":"line","quantity":1}', false, null, 'fulfillment');
      ${canceled ? "" : `insert into reservation_item values ('reservation', 'pool', 'warehouse', 'line', '2025-12-01', '2025-12-01', null, 2);`}
      update inventory_level set stocked_quantity = 20, reserved_quantity = ${reserved};
      update inventory_level set stocked_quantity = stocked_quantity ${canceled ? "+" : "-"} 2;
    `)
    expect(await stock()).toBe(adjusted)
    // The physical adjustment has completed, but its action and reservation
    // changes are paused. The removal import includes that adjustment.
    await applied(adjusted, -5, reserved)
    await db.raw("update inventory_level set stocked_quantity = ?", [recounted])
    await sql.exec(`
      update order_change set status = 'confirmed', confirmed_at = '2026-01-02';
      update order_change_action set applied = true;
      ${canceled
        ? `update fulfillment set canceled_at = '2026-01-02';
           insert into reservation_item values ('reservation', 'pool', 'warehouse', 'line', '2026-01-02', '2026-01-02', null, 2);`
        : "update reservation_item set deleted_at = '2026-01-02', updated_at = '2026-01-02';"}
      update inventory_level set reserved_quantity = ${finalReserved};
    `)
    const inferredReason = canceled ? "fulfillment_canceled" : "order_fulfilled"
    if (writer !== "undo") {
      await settleItems(scope, ["pool"], writer === "actor" ? { actor_id: "staff" } : { source: writer as "event" | "job" })
      expect((await movements()).at(-1)?.reason).toBe(inferredReason)
    }
    expect(await undo()).toMatchObject({ restored: 0, conflicts: [{
      inventory_item_id: "pool",
      reason: writer === "undo"
        ? "Stock is still settling or was changed; try again in a minute or adjust by hand."
        : "Stock is still settling or was changed; adjust by hand.",
    }] })
    expect(await stock()).toBe(recounted)
    expect((await movements()).at(-1)).toEqual({ reason: writer === "undo" ? "unattributed" : inferredReason, stocked_before: adjusted - 5, stocked_after: recounted })
    if (writer !== "undo") {
      expect((await db.raw("select metadata from inventory_movement where reason = ?", [inferredReason])).rows)
        .toEqual([{ metadata: { attribution_inferred: true } }])
    }
    expect((await db.raw("select status from stock_import")).rows[0].status).toBe("applied")
    // A delayed writer and another undo cannot turn this ambiguity into a sale.
    expect(await settleItems(scope, ["pool"])).toEqual([])
    expect(await undo()).toMatchObject({ restored: 0, conflicts: [expect.anything()] })
    expect(await stock()).toBe(recounted)
  })

  it.each([
    { reason: "order_fulfilled", metadata: null },
    { reason: "order_canceled", metadata: null },
    { reason: "fulfillment_canceled", metadata: null },
    { reason: "return_restock", metadata: null },
    { reason: "order_fulfilled", metadata: {} },
    { reason: "order_fulfilled", metadata: { stock_unit: null } },
    { reason: "order_fulfilled", metadata: { attribution_inferred: null } },
    { reason: "order_fulfilled", metadata: { attribution_inferred: "false" } },
  ])("preserves the recount of 11 after a legacy $reason with metadata $metadata", async ({ reason, metadata }) => {
    // Fulfillment adjusted 20 to 18 before confirmation. The removal import
    // included that adjustment, then staff recounted its remaining 13 to 11.
    await applied(18, -5, 2)
    await sql.exec("update inventory_level set stocked_quantity = 11, reserved_quantity = 0")
    // Model the previous reconciler's saved row after delayed confirmation.
    // Its source, actor and order link do not prove an atomic stock write.
    await db.raw(`insert into inventory_movement
      (id, inventory_item_id, location_id, reason, source, stocked_before, stocked_after,
       reserved_before, reserved_after, actor_id, order_id, metadata, created_at)
      values ('legacy-physical', 'pool', 'warehouse', ?, 'tool', 13, 11,
        2, 0, 'staff', 'order', ?::jsonb, '2026-01-02')`,
    [reason, metadata === null ? null : JSON.stringify(metadata)])
    const count = (await movements()).length
    expect(await undo()).toMatchObject({ restored: 0, conflicts: [{
      inventory_item_id: "pool", reason: "Stock is still settling or was changed; adjust by hand.",
    }] })
    expect(await stock()).toBe(11)
    expect(await movements()).toHaveLength(count)
    expect((await db.raw("select status from stock_import")).rows[0].status).toBe("applied")
    expect(await undo()).toMatchObject({ restored: 0, conflicts: [expect.anything()] })
    expect(await stock()).toBe(11)
  })

  it.each(["fulfillment", "cancellation", "return"])("refuses an unrecorded %s even with completed action evidence", async (kind) => {
    const canceled = kind === "cancellation"
    await applied(20, -5, kind === "fulfillment" ? 2 : 0)
    if (kind === "return") {
      await received()
    } else {
      await sql.exec(`
        insert into "order" values ('order', 'pending', null);
        insert into order_item values ('order', 'line');
        insert into reservation_item values ('reservation', 'pool', 'warehouse', 'line',
          ${canceled ? "'2026-01-02', '2026-01-02', null" : "'2025-12-01', '2026-01-02', '2026-01-02'"}, 2);
        insert into fulfillment values ('fulfillment', 'warehouse', ${canceled ? "'2026-01-02'" : "null"}, null);
        insert into fulfillment_item values ('fulfillment', 'line', 'pool', 2, null);
        insert into order_change values ('fulfillment-change', null, 'order', 'confirmed', '2026-01-02', null, null);
        insert into order_change_action values ('action', 'fulfillment-change', '${canceled ? "CANCEL_ITEM_FULFILLMENT" : "FULFILL_ITEM"}',
          '{"reference_id":"line","quantity":1}', true, null, 'fulfillment');
      `)
    }
    await db.raw("update inventory_level set stocked_quantity = ?, reserved_quantity = ?", [kind === "fulfillment" ? 13 : 17, canceled ? 2 : 0])
    expect(await undo()).toMatchObject({ restored: 0, conflicts: [{
      reason: "Stock is still settling or was changed; try again in a minute or adjust by hand.",
    }] })
    expect(await stock()).toBe(kind === "fulfillment" ? 13 : 17)
  })

  it.each(["order_reserved", "order_canceled", "reservation_released"] as const)("keeps recorded reservation-only %s changes", async (reason) => {
    await applied(20, -5, reason === "order_reserved" ? 0 : 2)
    await db.raw("update inventory_level set reserved_quantity = ?", [reason === "order_reserved" ? 2 : 0])
    await settleItems(scope, ["pool"], { reason, order_id: "order" })
    expect(await undo()).toMatchObject({ restored: 1, conflicts: [] })
    expect(await stock()).toBe(20)
  })

  it("ignores inferred physical movements before the import's ledger boundary", async () => {
    await applied(20, -5)
    await sql.exec(`
      update inventory_movement set stocked_before = 18, stocked_after = 18, created_at = '2025-12-30' where reason = 'baseline';
      insert into inventory_movement
        (id, inventory_item_id, location_id, reason, source, stocked_before, stocked_after,
         reserved_before, reserved_after, metadata, created_at)
        values ('older-return', 'pool', 'warehouse', 'return_restock', 'event', 18, 20,
          0, 0, '{"attribution_inferred":true}', '2025-12-31');
    `)
    expect(await undo()).toMatchObject({ restored: 1, conflicts: [] })
    expect(await stock()).toBe(20)
  })

  it("keeps a fulfillment recorded atomically with its physical adjustment before undo", async () => {
    await applied(20, -5, 2)
    await db.transaction(async (trx) => {
      await trx.raw("update inventory_level set stocked_quantity = 13, reserved_quantity = 0")
      await trx.raw(`insert into inventory_movement
        (id, inventory_item_id, location_id, reason, source, stocked_before, stocked_after,
         reserved_before, reserved_after, order_id, metadata, created_at)
        values ('recorded-fulfillment', 'pool', 'warehouse', 'order_fulfilled', 'tool', 15, 13,
          2, 0, 'order', '{"attribution_inferred":false}', '2026-01-02')`)
    })
    expect(await undo()).toMatchObject({ restored: 1, conflicts: [] })
    expect(await stock()).toBe(18)
    expect(await movements()).toContainEqual({ reason: "order_fulfilled", stocked_before: 15, stocked_after: 13 })
  })

  it.each(["event", "actor"])("refuses a physical return attributed by the %s handler after adjustment", async (writer) => {
    await applied(10, 5)
    await sql.exec("update inventory_level set stocked_quantity = 17")
    await settleItems(scope, ["pool"], {
      reason: "return_restock", order_id: "order", ref: "return",
      ...(writer === "actor" ? { actor_id: "staff" } : {}),
    })
    expect(await undo()).toMatchObject({ restored: 0, conflicts: [{
      reason: "Stock is still settling or was changed; adjust by hand.",
    }] })
    expect(await stock()).toBe(17)
  })

  it("undoes an untouched import when the baseline identifier sorts after its movement", async () => {
    await applied(10, 5)
    // Entity IDs are not monotonic within a millisecond. Force the adverse
    // ordering so a collapsed fixture timestamp cannot pass by chance.
    await sql.exec("update inventory_movement set id = case when reason = 'baseline' then 'z-baseline' else 'a-import' end")
    expect(await undo()).toMatchObject({ restored: 1, conflicts: [] })
    expect(await stock()).toBe(10)
    expect(await movements()).toEqual([
      { reason: "baseline", stocked_before: 10, stocked_after: 10 },
      { reason: "restock_import", stocked_before: 10, stocked_after: 15 },
      { reason: "restock_rollback", stocked_before: 15, stocked_after: 10 },
    ])
  })

  it("does not undo a staff increase while a confirmed return's inventory step is paused", async () => {
    await applied(10, 5)
    await sql.exec("update inventory_level set stocked_quantity = 17")
    // Order changes have committed, but the inventory step is waiting for the
    // same item lock held by undo. Its completion evidence does not exist yet.
    await received(1, false)
    expect(await undo()).toMatchObject({ restored: 0, conflicts: [expect.anything()] })
    expect(await stock()).toBe(17)
    await sql.exec("update inventory_level set stocked_quantity = stocked_quantity + 2")
    expect(await stock()).toBe(19)
  })

  it.each(["completed", "historical line versions", "missing", "unapplied", "old", "other location", "quantity mismatch"])("checks inferred partial fulfillment evidence and keeps the remaining reservation: %s", async (kind) => {
    await applied(10, 5)
    await sql.exec(`
      insert into "order" values ('order', 'pending', null);
      insert into order_item values ('order', 'line');
      insert into reservation_item values ('reservation', 'pool', 'warehouse', 'line', '2026-01-02', '2026-01-02', null, 4);
      update inventory_level set reserved_quantity = 4;
    `)
    await settleItems(scope, ["pool"])
    await sql.exec(`
      update inventory_movement set created_at = '2026-01-03' where reason = 'order_reserved';
      update reservation_item set quantity = 3, updated_at = '2026-01-04';
      update inventory_level set stocked_quantity = 14, reserved_quantity = 3;
      insert into fulfillment values ('fulfillment', 'warehouse', null, null);
      insert into fulfillment_item values ('fulfillment', 'line', 'pool', 1, null);
      insert into order_change values ('fulfillment-change', null, 'order', 'confirmed', '2026-01-04', null, null);
      insert into order_change_action values ('fulfill', 'fulfillment-change', 'FULFILL_ITEM', '{"reference_id":"line","quantity":1}', true, null, 'fulfillment');
    `)
    const invalid: Record<string, string> = {
      missing: "delete from order_change_action where id = 'fulfill'",
      unapplied: "update order_change_action set applied = false where id = 'fulfill'",
      old: "update order_change set confirmed_at = '2026-01-02' where id = 'fulfillment-change'",
      "other location": "update fulfillment set location_id = 'elsewhere'",
      "quantity mismatch": "update fulfillment_item set quantity = 2",
    }
    if (kind === "historical line versions") await sql.exec("insert into order_item values ('order', 'line')")
    if (invalid[kind]) await sql.exec(invalid[kind])
    await settleItems(scope, ["pool"])
    const valid = kind === "completed" || kind === "historical line versions"
    expect(await undo()).toMatchObject({ restored: 0, conflicts: [expect.anything()] })
    expect(await stock()).toBe(14)
    expect((await movements()).some((row) => row.reason === "order_fulfilled")).toBe(valid)
    expect(Number((await db.raw("select reserved_quantity from inventory_level")).rows[0].reserved_quantity)).toBe(3)
    expect(Number((await db.raw("select quantity from reservation_item")).rows[0].quantity)).toBe(3)
  })

  it.each(["2026-01-02 00:00:01", "2026-01-02 00:00:00.000002"])("ignores an already recorded reservation when classifying inferred full fulfillment: %s", async (fulfilledAt) => {
    await applied(10, 5, 4)
    await sql.exec(`
      insert into "order" values ('order', 'pending', null), ('other-order', 'pending', null);
      insert into order_item values ('order', 'line'), ('other-order', 'other-line');
      insert into reservation_item values
        ('fulfilled', 'pool', 'warehouse', 'line', '2025-12-01', '${fulfilledAt}', '${fulfilledAt}', 4),
        ('recorded', 'pool', 'warehouse', 'other-line', '2026-01-01 23:59:58', '2026-01-01 23:59:58', null, 2);
      update inventory_level set reserved_quantity = 6;
    `)
    await settleItems(scope, ["pool"])
    await sql.exec(`
      update inventory_movement set created_at = '2026-01-02 00:00:00.000001' where reason = 'order_reserved';
      update inventory_level set stocked_quantity = 11, reserved_quantity = 2;
      insert into fulfillment values ('fulfillment', 'warehouse', null, null);
      insert into fulfillment_item values ('fulfillment', 'line', 'pool', 4, null);
      insert into order_change values ('fulfillment-change', null, 'order', 'confirmed', '${fulfilledAt}', null, null);
      insert into order_change_action values ('fulfill', 'fulfillment-change', 'FULFILL_ITEM', '{"reference_id":"line","quantity":2}', true, null, 'fulfillment');
    `)
    await settleItems(scope, ["pool"])
    expect((await db.raw("select order_id from inventory_movement where reason = 'order_fulfilled'")).rows).toEqual([{ order_id: "order" }])
    expect(await undo()).toMatchObject({ restored: 0, conflicts: [{ reason: "Stock is still settling or was changed; adjust by hand." }] })
    expect(await stock()).toBe(11)
    expect((await movements()).some((row) => row.reason === "order_fulfilled")).toBe(true)
  })

  it("refuses a committed return inferred before undo", async () => {
    await applied(10, 5)
    await received()
    await sql.exec("update inventory_level set stocked_quantity = 17")
    await settleItems(scope, ["pool"])
    expect(await undo()).toMatchObject({ restored: 0, conflicts: [{ reason: "Stock is still settling or was changed; adjust by hand." }] })
    expect(await stock()).toBe(17)
    expect(await movements()).toContainEqual({ reason: "return_restock", stocked_before: 15, stocked_after: 17 })
    const count = (await movements()).length
    expect(await settleItems(scope, ["pool"], { reason: "return_restock", ref: "return" })).toEqual([])
    expect(await undo()).toMatchObject({ restored: 0, conflicts: [{ reason: "Stock is still settling or was changed; adjust by hand." }] })
    expect(await stock()).toBe(17)
    expect(await movements()).toHaveLength(count)
  })

  it("refuses multiple completed returns inferred before undo", async () => {
    await applied(10, 5)
    await received()
    await sql.exec(`
      insert into order_change values ('change-2', 'return', 'order', 'confirmed', '2026-01-03', null,
        '{"inventory_receipt":{"levels":[{"inventory_item_id":"pool","location_id":"warehouse","stocked":19,"quantity":2}]}}');
      insert into order_change_action values ('action-2', 'change-2', 'RECEIVE_RETURN_ITEM', '{"reference_id":"line","quantity":1}', true, null, null);
      update inventory_level set stocked_quantity = 19;
    `)
    await settleItems(scope, ["pool"])
    expect(await undo()).toMatchObject({ restored: 0, conflicts: [{ reason: "Stock is still settling or was changed; adjust by hand." }] })
    expect(await stock()).toBe(19)
  })

  it.each([
    "pending", "unapplied", "damaged", "other location", "other item", "unmanaged",
    "deleted link", "already recorded", "quantity mismatch", "stale stock proof", "wrong adjustment proof",
  ])("does not explain a stock increase with an ineligible return: %s", async (kind) => {
    await applied(10, 5)
    await received(kind === "quantity mismatch" ? 2 : 1)
    const changes: Record<string, string> = {
      pending: "update order_change set status = 'requested'",
      unapplied: "update order_change_action set applied = false",
      damaged: "update order_change_action set action = 'RECEIVE_DAMAGED_RETURN_ITEM'",
      "other location": `update "return" set location_id = 'elsewhere'`,
      "other item": "update product_variant_inventory_item set inventory_item_id = 'other'",
      unmanaged: "update product_variant set manage_inventory = false",
      "deleted link": "update product_variant_inventory_item set deleted_at = '2026-01-02'",
      "already recorded": "update order_change set confirmed_at = '2025-12-31'",
      "stale stock proof": `update order_change set metadata = jsonb_set(metadata, '{inventory_receipt,levels,0,stocked}', '19')`,
      "wrong adjustment proof": `update order_change set metadata = jsonb_set(metadata, '{inventory_receipt,levels,0,quantity}', '4')`,
    }
    if (changes[kind]) await sql.exec(changes[kind])
    await sql.exec("update inventory_level set stocked_quantity = 17")
    await settleItems(scope, ["pool"])
    expect(await undo()).toMatchObject({ restored: 0, conflicts: [expect.anything()] })
    expect(await stock()).toBe(17)
  })

  it("refuses a combined staff recount and canceled reservation instead of treating it as a sale", async () => {
    await applied(20, -5, 2)
    await sql.exec(`
      insert into "order" values ('order', 'canceled', '2026-01-02');
      insert into order_item values ('order', 'line');
      insert into reservation_item values ('reservation', 'pool', 'warehouse', 'line', '2025-12-01', '2026-01-02', '2026-01-02', 2);
      update inventory_level set stocked_quantity = 10, reserved_quantity = 0;
    `)
    await settleItems(scope, ["pool"])
    expect(await undo()).toMatchObject({ restored: 0, conflicts: [expect.objectContaining({ reason: expect.stringContaining("changed after the import") })] })
    expect(await stock()).toBe(10)
    expect((await movements()).at(-1)?.reason).not.toBe("order_fulfilled")
  })

  it("preserves a staff recount when a live order reservation is deleted without fulfillment", async () => {
    await applied(20, -5, 2)
    await sql.exec(`
      insert into "order" values ('order', 'pending', null);
      insert into order_item values ('order', 'line');
      insert into reservation_item values ('reservation', 'pool', 'warehouse', 'line', '2025-12-01', '2025-12-01', null, 2);
      update inventory_level set stocked_quantity = 13;
      update reservation_item set deleted_at = '2026-01-02', updated_at = '2026-01-02';
      update inventory_level set reserved_quantity = 0;
    `)
    expect(await undo()).toMatchObject({ restored: 0, conflicts: [expect.objectContaining({ reason: "Stock is still settling or was changed; try again in a minute or adjust by hand." })] })
    expect(await stock()).toBe(13)
    expect((await movements()).at(-1)).toEqual({ reason: "unattributed", stocked_before: 15, stocked_after: 13 })
    expect((await db.raw("select status from stock_import")).rows[0].status).toBe("applied")
  })

  it("preserves a staff recount when a new reservation has no fulfillment cancellation", async () => {
    await applied(20, -5)
    await sql.exec(`
      insert into "order" values ('order', 'pending', null);
      insert into order_item values ('order', 'line');
      update inventory_level set stocked_quantity = 17;
      insert into reservation_item values ('reservation', 'pool', 'warehouse', 'line', '2026-01-02', '2026-01-02', null, 2);
      update inventory_level set reserved_quantity = 2;
    `)
    expect(await undo()).toMatchObject({ restored: 0, conflicts: [expect.anything()] })
    expect(await stock()).toBe(17)
    expect((await movements()).at(-1)).toEqual({ reason: "unattributed", stocked_before: 15, stocked_after: 17 })
  })

  describe.each(["fulfillment", "cancellation"])("inferred native %s evidence through the undo route", (direction) => {
    it.each([
      "completed", "historical line versions", "missing fulfillment", "missing action", "unapplied", "pending",
      "old action", "other location", "other item", "other order", "other line", "other fulfillment",
      "quantity mismatch", "zero quantity", "deleted fulfillment", "deleted item", "deleted action",
      "wrong fulfillment state", "old cancellation",
    ])("requires matching completed physical quantities: %s", async (kind) => {
      const canceled = direction === "cancellation"
      await applied(20, -5, canceled ? 0 : 2)
      await sql.exec(`
        insert into "order" values ('order', 'pending', null);
        insert into order_item values ('order', 'line');
        insert into reservation_item values ('reservation', 'pool', 'warehouse', 'line',
          ${canceled ? "'2026-01-02', '2026-01-02', null" : "'2025-12-01', '2026-01-02', '2026-01-02'"}, 2);
        update inventory_level set stocked_quantity = ${canceled ? 17 : 13}, reserved_quantity = ${canceled ? 2 : 0};
        insert into fulfillment values ('fulfillment', 'warehouse', ${canceled ? "'2026-01-02'" : "null"}, null);
        insert into fulfillment_item values ('fulfillment', 'line', 'pool', 2, null);
        insert into order_change values ('fulfillment-change', null, 'order', 'confirmed', '2026-01-02', null, null);
        insert into order_change_action values ('action', 'fulfillment-change', '${canceled ? "CANCEL_ITEM_FULFILLMENT" : "FULFILL_ITEM"}',
          '{"reference_id":"line","quantity":1}', true, null, 'fulfillment');
      `)
      const invalid: Record<string, string> = {
        "missing fulfillment": "delete from fulfillment",
        "missing action": "delete from order_change_action",
        unapplied: "update order_change_action set applied = false",
        pending: "update order_change set status = 'requested'",
        "old action": "update order_change set confirmed_at = '2025-12-31'",
        "other location": "update fulfillment set location_id = 'elsewhere'",
        "other item": "update fulfillment_item set inventory_item_id = 'other'",
        "other order": "update order_change set order_id = 'other'",
        "other line": `update order_change_action set details = '{"reference_id":"other-line","quantity":1}'`,
        "other fulfillment": "update order_change_action set reference_id = 'other'",
        "quantity mismatch": "update fulfillment_item set quantity = 1",
        "zero quantity": "update fulfillment_item set quantity = 0",
        "deleted fulfillment": "update fulfillment set deleted_at = '2026-01-02'",
        "deleted item": "update fulfillment_item set deleted_at = '2026-01-02'",
        "deleted action": "update order_change_action set deleted_at = '2026-01-02'",
        "wrong fulfillment state": `update fulfillment set canceled_at = ${canceled ? "null" : "'2026-01-02'"}`,
        "old cancellation": "update fulfillment set canceled_at = '2025-12-31'",
      }
      if (kind === "historical line versions") await sql.exec("insert into order_item values ('order', 'line')")
      if (invalid[kind]) await sql.exec(invalid[kind])
      await settleItems(scope, ["pool"])
      const valid = kind === "completed" || kind === "historical line versions"
      expect(await undo()).toMatchObject({ restored: 0, conflicts: [expect.anything()] })
      expect(await stock()).toBe(canceled ? 17 : 13)
      expect((await movements()).some((row) => row.reason === (canceled ? "fulfillment_canceled" : "order_fulfilled"))).toBe(valid)
      expect(Number((await db.raw("select reserved_quantity from inventory_level")).rows[0].reserved_quantity)).toBe(canceled ? 2 : 0)
    })
  })

  it.each(["no reservation evidence", "mixed changes"])("refuses ambiguous stock changes: %s", async (kind) => {
    await applied(20, -5, 2)
    await sql.exec(`update inventory_level set stocked_quantity = 10, reserved_quantity = ${kind === "mixed changes" ? 3 : 0}`)
    expect(await undo()).toMatchObject({ restored: 0, conflicts: [expect.anything()] })
    expect(await stock()).toBe(10)
  })
})
