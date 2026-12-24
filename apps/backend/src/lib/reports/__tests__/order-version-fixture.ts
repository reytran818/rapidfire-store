import { newPGlite } from "../../__tests__/pglite"

// Synthetic shared schema for executing report and impact queries without a server.
export async function orderVersionFixture() {
  const db = await newPGlite()
  await db.exec(`
    create table "order" (id text, display_id int, custom_display_id text, created_at timestamptz,
      status text, customer_id text, email text, metadata jsonb, currency_code text,
      version int, deleted_at timestamptz, is_draft_order boolean);
    create table order_payment_collection (order_id text, payment_collection_id text, deleted_at timestamptz);
    create table payment_collection (id text, status text, deleted_at timestamptz);
    create table payment (id text, payment_collection_id text, provider_id text, canceled_at timestamptz,
      created_at timestamptz, deleted_at timestamptz);
    create table capture (payment_id text, amount numeric, created_at timestamptz, deleted_at timestamptz);
    create table refund (payment_id text, amount numeric, created_at timestamptz, created_by text, deleted_at timestamptz);
    create table staff_flag (target_type text, target_id text, flag text, deleted_at timestamptz);
    create table loyalty_account (customer_id text, metadata jsonb, deleted_at timestamptz);
    create table order_item (order_id text, item_id text, version int, quantity numeric, unit_price numeric, deleted_at timestamptz);
    create table order_line_item (id text, unit_price numeric, is_tax_inclusive boolean, deleted_at timestamptz);
    create table order_line_item_adjustment (item_id text, amount numeric, version int, deleted_at timestamptz);
    create table order_line_item_tax_line (item_id text, rate numeric, deleted_at timestamptz);
    create table order_shipping (order_id text, shipping_method_id text, version int, deleted_at timestamptz,
      return_id text, claim_id text, exchange_id text);
    create table order_shipping_method (id text, amount numeric, is_tax_inclusive boolean, deleted_at timestamptz);
    create table order_shipping_method_adjustment (shipping_method_id text, amount numeric, version int, deleted_at timestamptz);
    create table order_shipping_method_tax_line (shipping_method_id text, rate numeric, deleted_at timestamptz);
    create table order_credit_line (order_id text, reference text, amount numeric, version int, deleted_at timestamptz);
    create table order_summary (order_id text, totals jsonb, version int, deleted_at timestamptz);
    insert into "order" values ('ord_fixture',1,null,'2026-10-02','pending',null,null,null,'usd',2,null,false);
    insert into payment_collection values ('pc_fixture','completed',null);
    insert into order_payment_collection values ('ord_fixture','pc_fixture',null);
    insert into order_item values ('ord_fixture','item_fixture',1,1,20,null), ('ord_fixture','item_fixture',2,1,20,null);
    insert into order_line_item values ('item_fixture',20,true,null);
    insert into order_line_item_tax_line values ('item_fixture',25,null);
    insert into order_shipping values ('ord_fixture','ship_fixture',1,null,null,null,null), ('ord_fixture','ship_fixture',2,null,null,null,null);
    insert into order_shipping_method values ('ship_fixture',10,true,null);
    insert into order_shipping_method_tax_line values ('ship_fixture',25,null);
    insert into order_summary values ('ord_fixture','{"original_order_total":30}',2,null);
  `)
  return db
}
