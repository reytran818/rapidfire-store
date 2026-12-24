import { newPGlite } from "../../__tests__/pglite"
import { orderVersionFixture } from "../../reports/__tests__/order-version-fixture"
import { IMPACT_SQL } from "../impact"

// Allow cold WASM startup under the shared lane resource limit.
jest.setTimeout(120_000)

it("aggregates paid native orders in cents by currency, exact relation versions only, without multiplying line totals", async () => {
  const db = await newPGlite()
  try {
    await db.exec(`
      create table "order" (id text, created_at timestamptz, deleted_at timestamptz, status text, is_draft_order boolean, customer_id text, currency_code text, version int, custom_display_id text, metadata jsonb);
      create table order_payment_collection (order_id text, payment_collection_id text, deleted_at timestamptz);
      create table payment_collection (id text, status text, deleted_at timestamptz);
      create table staff_flag (target_type text, target_id text, flag text, deleted_at timestamptz);
      create table loyalty_account (customer_id text, metadata jsonb, deleted_at timestamptz);
      create table order_item (order_id text, item_id text, version int, deleted_at timestamptz);
      create table order_line_item_adjustment (item_id text, amount numeric, version int, deleted_at timestamptz);
      create table order_shipping (order_id text, shipping_method_id text, version int, deleted_at timestamptz, return_id text, claim_id text, exchange_id text);
      create table order_shipping_method_adjustment (shipping_method_id text, amount numeric, version int, deleted_at timestamptz);
      create table order_credit_line (order_id text, reference text, amount numeric, version int, deleted_at timestamptz);
      insert into "order" values ('ord_paid','2026-10-02',null,'pending',false,'cus_a','usd',2,null,null), ('ord_unpaid','2026-10-02',null,'pending',false,'cus_a','usd',2,null,null), ('ord_cancel','2026-10-02',null,'canceled',false,'cus_a','usd',2,null,null);
      insert into "order" select 'ord_deleted',created_at,'2026-10-03',status,is_draft_order,customer_id,currency_code,version,null,null from "order" where id = 'ord_paid';
      insert into "order" select 'ord_draft',created_at,deleted_at,status,true,customer_id,currency_code,version,null,null from "order" where id = 'ord_paid';
      insert into "order" select 'ord_import',created_at,deleted_at,status,false,customer_id,currency_code,version,'42','{"legacy_order_number":"42","legacy_order_id":"legacy_42"}' from "order" where id = 'ord_paid';
      insert into "order" select 'ord_tester',created_at,deleted_at,status,false,'cus_tester',currency_code,version,null,null from "order" where id = 'ord_paid';
      insert into "order" select 'ord_staff_customer',created_at,deleted_at,status,false,'cus_staff',currency_code,version,null,null from "order" where id = 'ord_paid';
      insert into "order" select 'ord_staff_order',created_at,deleted_at,status,false,customer_id,currency_code,version,null,null from "order" where id = 'ord_paid';
      insert into staff_flag values ('customer','cus_staff','tester',null), ('order','ord_staff_order','tester',null);
      insert into loyalty_account values ('cus_tester','{"legacy_internal":{"is_tester":true}}',null);
      insert into "order" select 'ord_eur',created_at,deleted_at,status,is_draft_order,customer_id,'eur',version,null,null from "order" where id = 'ord_paid';
      insert into payment_collection values ('pc','completed',null);
      insert into order_payment_collection select id,'pc',null from "order" where id <> 'ord_unpaid';
      insert into order_item values ('ord_paid','item_a',2,null), ('ord_paid','item_b',2,null), ('ord_unpaid','item_u',2,null);
      insert into order_line_item_adjustment values ('item_a',99,1,null), ('item_a',1.25,2,null), ('item_a',99,3,null), ('item_a',99,2,'2026-10-03'), ('item_b',2,1,null), ('item_u',999,2,null);
      insert into order_shipping values ('ord_paid','ship_a',2,null,null,null,null);
      insert into order_shipping_method_adjustment values ('ship_a',99,1,null), ('ship_a',0.75,2,null);
      insert into order_credit_line values ('ord_paid','payment_method_discount',9,1,null), ('ord_paid','payment_method_discount',0.5,2,null), ('ord_paid','payment_method_fee',-0.25,2,null), ('ord_paid','store-credit',1,2,null);
    `)
    let binding = 0
    const result = await db.query(IMPACT_SQL.replace(/\?/g, () => `$${++binding}`), ["2026-10-01", "2026-10-08"])
    expect(result.rows).toEqual([expect.objectContaining({ currency_code: "eur", orders: 1, promotion_discount_cents: 0, payment_discount_cents: 0, payment_fee_cents: 0, store_credit_cents: 0 }), expect.objectContaining({ currency_code: "usd", orders: 1, promotion_discount_cents: 200, payment_discount_cents: 50, payment_fee_cents: 25, store_credit_cents: 100, promotion_orders: 1, payment_discount_orders: 1, payment_fee_orders: 1, store_credit_orders: 1 })])
  } finally { await db.close() }
})

it.each([
  ["item adjustments", "insert into order_line_item_adjustment values ('item_fixture',5,1,null)"],
  ["shipping adjustments", "insert into order_shipping_method_adjustment values ('ship_fixture',5,1,null)"],
  ["payment discount", "insert into order_credit_line values ('ord_fixture','payment_method_discount',5,1,null)"],
  ["payment fee", "insert into order_credit_line values ('ord_fixture','payment_method_fee',-5,1,null)"],
  ["store credit", "insert into order_credit_line values ('ord_fixture','store-credit',5,1,null)"],
])("does not resurrect removed %s or count an affected order", async (_name, seed) => {
  const db = await orderVersionFixture()
  try {
    await db.exec(seed)
    let binding = 0
    const result = await db.query(IMPACT_SQL.replace(/\?/g, () => `$${++binding}`), ["2026-10-01", "2026-10-08"])
    expect(result.rows).toEqual([{
      currency_code: "usd", orders: 1, promotion_discount_cents: 0, payment_discount_cents: 0,
      payment_fee_cents: 0, store_credit_cents: 0, promotion_orders: 0,
      payment_discount_orders: 0, payment_fee_orders: 0, store_credit_orders: 0,
    }])
  } finally { await db.close() }
})
