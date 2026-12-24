import { newPGlite } from "../../__tests__/pglite"
import { CAMPAIGN_RESULTS_SQL } from "../results"

// Allow cold WASM startup under the shared lane resource limit.
jest.setTimeout(120_000)

it("counts sends and later paid recipient orders once, with no causal attribution or personal data", async () => {
  const db = await newPGlite()
  try {
    await db.exec(`
      create table notification (resource_id text, resource_type text, template text, status text, "to" text, created_at timestamptz, deleted_at timestamptz);
      create table "order" (id text, email text, customer_id text, created_at timestamptz, deleted_at timestamptz, status text, is_draft_order boolean, custom_display_id text, metadata jsonb);
      create table order_payment_collection (order_id text, payment_collection_id text, deleted_at timestamptz);
      create table payment_collection (id text, status text, deleted_at timestamptz);
      create table staff_flag (target_type text, target_id text, flag text, deleted_at timestamptz);
      create table loyalty_account (customer_id text, metadata jsonb, deleted_at timestamptz);
      insert into notification values
        ('cmp_a','campaign','store-news','success','a@example.com','2026-10-01',null),
        ('cmp_a','campaign','store-news','success','a@example.com','2026-10-01',null),
        ('cmp_a','campaign','store-news','failure','b@example.com','2026-10-01',null),
        ('cmp_test','campaign_test','store-news','success','a@example.com','2026-10-01',null);
      insert into "order" values
        ('ord_paid','A@example.com','cus_a','2026-10-02',null,'pending',false,null,null),
        ('ord_before','a@example.com','cus_a','2026-09-30',null,'pending',false,null,null),
        ('ord_late','a@example.com','cus_a','2026-10-08',null,'pending',false,null,null),
        ('ord_failed_recipient','b@example.com','cus_b','2026-10-02',null,'pending',false,null,null),
        ('ord_unpaid','a@example.com','cus_a','2026-10-02',null,'pending',false,null,null),
        ('ord_cancel','a@example.com','cus_a','2026-10-02',null,'canceled',false,null,null);
      insert into "order" select 'ord_deleted',email,customer_id,created_at,'2026-10-03',status,is_draft_order,custom_display_id,metadata from "order" where id = 'ord_paid';
      insert into "order" select 'ord_draft',email,customer_id,created_at,deleted_at,status,true,custom_display_id,metadata from "order" where id = 'ord_paid';
      insert into "order" select 'ord_import',email,customer_id,created_at,deleted_at,status,false,'42','{"legacy_order_number":"42","legacy_order_id":"legacy_42"}' from "order" where id = 'ord_paid';
      insert into "order" select 'ord_tester',email,'cus_tester',created_at,deleted_at,status,false,null,null from "order" where id = 'ord_paid';
      insert into "order" select 'ord_staff_customer',email,'cus_staff',created_at,deleted_at,status,false,null,null from "order" where id = 'ord_paid';
      insert into "order" select 'ord_staff_order',email,customer_id,created_at,deleted_at,status,false,null,null from "order" where id = 'ord_paid';
      insert into staff_flag values ('customer','cus_staff','tester',null), ('order','ord_staff_order','tester',null);
      insert into loyalty_account values ('cus_tester','{"legacy_internal":{"is_tester":true}}',null);
      insert into payment_collection values ('pc_paid','completed',null);
      insert into order_payment_collection select id,'pc_paid',null from "order" where id <> 'ord_unpaid';
    `)
    let binding = 0
    const result = await db.query(CAMPAIGN_RESULTS_SQL.replace(/\?/g, () => `$${++binding}`), [7, 25])
    expect(result.rows).toEqual([{ campaign_id: "cmp_a", sent: 1, failed: 1, pending: 0, orders: 1 }])
    expect(JSON.stringify(result.rows)).not.toMatch(/example.com|cus_a/)
  } finally {
    await db.close()
  }
})
