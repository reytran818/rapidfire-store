import { Migration20261011031430 } from "../../../../modules/visitor-tracking/migrations/Migration20261011031430"
import { Migration20261203120000 } from "../../../../modules/visitor-tracking/migrations/Migration20261203120000"

/** Only synthetic tables. Used in isolated PGlite and the rollback-only performance harness. */
export async function fixtureSchema(): Promise<string> {
  const statements: string[] = []
  for (const Type of [Migration20261011031430, Migration20261203120000]) {
    const migration = new Type({} as never, {} as never)
    await migration.up()
    statements.push(...migration.getQueries().map(String))
  }
  return (
    statements.join("\n") +
    `
    create table "order" (id text primary key, created_at timestamptz, status text, deleted_at timestamptz,
      is_draft_order boolean default false, currency_code text default 'usd', version integer default 1, shipping_address_id text);
    create table order_address (id text primary key, postal_code text, country_code text, deleted_at timestamptz);
    create table order_summary (id text primary key, order_id text, version integer, totals jsonb, deleted_at timestamptz);
    create index on order_summary(order_id, version) where deleted_at is null;
    create table order_item (id text primary key, order_id text, item_id text, version integer, quantity numeric, deleted_at timestamptz);
    create index on order_item(order_id, version) where deleted_at is null;
    create table order_line_item (id text primary key, product_id text, deleted_at timestamptz);
    create table product (id text primary key, title text, deleted_at timestamptz);
    create table search_demand (id text primary key, day text, query text, searches int, zero_result int, source_hashes text[], deleted_at timestamptz);
    create index on search_demand(day) where deleted_at is null;
  `
  )
}

export const FIXTURE = `
insert into visitor (id,first_seen_at,last_seen_at,session_count,device_type,browser,os) values
 ('a','2026-12-01T10:00:00Z','2026-12-01T11:00:00Z',1,'mobile','Chrome','Android'),
 ('b','2026-11-01T10:00:00Z','2026-12-01T11:00:00Z',2,'mobile','Safari','iOS'),
 ('c','2026-12-01T10:00:00Z','2026-12-01T11:00:00Z',1,'desktop','Firefox','Linux'),
 ('d','2026-12-01T10:00:00Z','2026-12-01T11:00:00Z',1,'mobile','Chrome','Android');
insert into "order" (id,created_at,status,shipping_address_id) values
 ('o1','2026-12-01T10:06:00Z','pending','ad1'),
 ('o2','2026-12-01T10:06:00Z','pending','ad1'),
 ('o3','2026-12-01T10:06:00Z','completed','ad1'),
 ('canceled','2026-12-01T10:06:00Z','canceled','ad1');
insert into order_address (id,postal_code,country_code) values ('ad1','90012-1234','us');
insert into order_summary (id,order_id,version,totals) select id,id,1,'{"original_order_total":10.25}'::jsonb from "order";
insert into visitor_event (id,visitor_id,session_id,type,occurred_at,product_id,landing,utm_source,utm_medium,utm_campaign,path)
 select v.id||'-'||n,v.id,'session-'||v.id,
 case n when 0 then 'page_view' when 1 then 'product_view' when 2 then 'add_to_cart' when 3 then 'begin_checkout'
 when 4 then 'add_shipping_info' else 'add_payment_info' end,
 '2026-12-01T10:00:00Z'::timestamptz+n*interval '1 minute',
 case when n in (1,2) then 'p1' end,n=0,'test-source','test-medium','test-campaign','/us/store'
 from visitor v cross join generate_series(0,5) n where v.id in ('a','b','c');
update visitor_event set quantity=2 where type='add_to_cart';
insert into visitor_event (id,visitor_id,session_id,type,occurred_at,order_id,value,currency_code) values
 ('pa','a','session-a','purchase','2026-12-01T10:06:00Z','o1',10.25,'USD'),
 ('pb','b','session-b','purchase','2026-12-01T10:06:00Z','o2',10.25,'USD'),
 ('pc','c','session-c','purchase','2026-12-01T10:06:00Z','o3',10.25,'USD'),
 ('pd','d','session-d','purchase','2026-12-01T10:06:00Z','canceled',10.25,'USD');
insert into visitor_event (id,visitor_id,session_id,type,occurred_at,detail,params) values
 ('zero','a','session-a','search','2026-12-01T10:07:00Z','0',null),
 ('scroll','a','session-a','scroll_depth','2026-12-01T10:07:00Z',null,'{"pct":50}');
insert into product(id,title) values ('p1','TEST product');
insert into order_line_item(id,product_id) values ('li1','p1');
insert into order_item(id,order_id,item_id,version,quantity) select id,id,'li1',1,2 from "order";
insert into visitor_event (id,visitor_id,type,occurred_at,latitude,longitude) select 'loc-'||id,id,'device_location',
 '2026-11-30T10:00:00Z',34.052,-118.244 from visitor where id in ('a','b','c');
`
