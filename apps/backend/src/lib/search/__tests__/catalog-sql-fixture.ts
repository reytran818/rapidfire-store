import type { PGlite } from "@electric-sql/pglite"
import { newPGlite, PGLITE_TIMEOUT_MS } from "../../__tests__/pglite"
import knex from "knex"
import type { Db } from "../db"
import { CREATE_TABLE_SQL, CREATE_BUDGET_TABLE_SQL } from "../schema-sql"

// Boot once per suite. Each fixture rolls back its own schema and synthetic rows.
let pg: PGlite
beforeAll(async () => {
  pg = await newPGlite()
  await pg.waitReady
}, PGLITE_TIMEOUT_MS)
afterAll(async () => { await pg?.close() }, 60_000)

// Real installed pricing query and selection, with only its SQL driver and
// unused preference/rule reads replaced. All catalog rows are synthetic.
export async function catalogSqlFixture() {
  await pg.exec("begin")
  const raw: Db["raw"] = async (sql, bindings = []) => {
    if (sql.includes("pg_advisory_xact_lock")) return { rows: [] }
    let n = 0
    return pg.query(sql.replace(/\?/g, () => `$${++n}`), [...bindings])
  }
  const builder = knex({ client: "pg" })
  builder.client.runner = ((query: any) => ({ run: async () => {
    const statement = query.toSQL()
    const result = await raw(statement.sql, statement.bindings) as { rows: unknown[] }
    return result.rows
  } })) as any
  const close = async () => {
    try { await pg.exec("rollback") } finally { await builder.destroy() }
  }
  try {
    const { PricingRepository } = require("@medusajs/pricing/dist/repositories/pricing")
    const { default: PricingModuleService } = require("@medusajs/pricing/dist/services/pricing-module")
    const repo = new PricingRepository({})
    repo.getActiveManager = () => ({ getKnex: () => builder })
    const pricing = Object.create(PricingModuleService.prototype)
    pricing.baseRepository_ = { getFreshManager: () => ({}) }
    pricing.pricingRepository_ = repo
    pricing.listPriceRules = async () => []
    pricing.listPricePreferences_ = async () => []
    const db: Db = { raw }
    Object.assign(db, { calculatePrices: pricing.calculatePrices.bind(pricing) })
    db.transaction = async (work) => work(db)
    await pg.exec(CREATE_TABLE_SQL)
    await pg.exec(CREATE_BUDGET_TABLE_SQL)
    const tables: Record<string, string> = {
      product: "id text, handle text, title text, subtitle text, description text, thumbnail text, created_at timestamptz, metadata jsonb, status text, deleted_at timestamptz",
      product_variant: "id text, product_id text, title text, manage_inventory boolean, allow_backorder boolean, deleted_at timestamptz",
      product_variant_inventory_item: "variant_id text, inventory_item_id text, required_quantity numeric, deleted_at timestamptz",
      inventory_level: "inventory_item_id text, location_id text, stocked_quantity numeric, reserved_quantity numeric, deleted_at timestamptz",
      inventory_item: "id text, deleted_at timestamptz",
      stock_location: "id text, deleted_at timestamptz",
      sales_channel: "id text, deleted_at timestamptz",
      sales_channel_stock_location: "sales_channel_id text, stock_location_id text, deleted_at timestamptz",
      product_variant_price_set: "variant_id text, price_set_id text, deleted_at timestamptz",
      price: "id text, price_set_id text, amount numeric, raw_amount jsonb, currency_code text, rules_count integer, min_quantity numeric, max_quantity numeric, price_list_id text, deleted_at timestamptz",
      price_list: "id text, status text, type text, rules_count integer, starts_at timestamptz, ends_at timestamptz, deleted_at timestamptz",
      price_rule: "id text, price_id text, attribute text, operator text default 'eq', value text, deleted_at timestamptz",
      price_list_rule: "id text, price_list_id text, attribute text, value jsonb, deleted_at timestamptz",
      region: "id text, currency_code text, deleted_at timestamptz",
      region_country: "iso_2 text, region_id text, deleted_at timestamptz",
      order_item: "item_id text, order_id text, quantity numeric, version integer, deleted_at timestamptz",
      order_line_item: "id text, product_id text",
      order: "id text, custom_display_id text, customer_id text, status text, version integer, created_at timestamptz, metadata jsonb, deleted_at timestamptz",
      order_payment_collection: "order_id text, payment_collection_id text, deleted_at timestamptz",
      payment_collection: "id text, status text, deleted_at timestamptz",
      product_sales_channel: "product_id text, sales_channel_id text, deleted_at timestamptz",
      product_category_product: "product_id text, product_category_id text",
      product_category: "id text, handle text, name text, rank integer, is_active boolean, is_internal boolean, deleted_at timestamptz",
      product_product_strain_strain_profile: "product_id text, strain_profile_id text, deleted_at timestamptz",
      strain_profile: "id text, strain_type text, lineage text, tier text, subcategory text, brands text[], effects text[], effects_source text, terpenes text[], flavor_notes text[], thc_percentage numeric, lab_certified boolean, thc_mg_per_unit numeric, thc_mg_total numeric, coa_url text, lab_tested_at timestamptz, data_source text, potency_unit text, featured boolean, on_sale boolean, rating numeric, deleted_at timestamptz",
      staff_flag: "target_type text, target_id text, flag text, deleted_at timestamptz",
      loyalty_account: "customer_id text, metadata jsonb, deleted_at timestamptz",
    }
    for (const [table, columns] of Object.entries(tables)) await pg.exec(`create table "${table}" (${columns})`)
    await pg.exec(`
      insert into product (id, handle, title, status) values ('p', 'flower', 'Flower', 'published');
      insert into product_sales_channel (product_id, sales_channel_id) values ('p', 'sc_a'), ('p', 'sc_b');
      insert into sales_channel (id) values ('sc_a'), ('sc_b');
      insert into stock_location (id) values ('loc_a'), ('loc_b');
      insert into sales_channel_stock_location (sales_channel_id, stock_location_id) values ('sc_a', 'loc_a'), ('sc_b', 'loc_b');
      insert into product_variant (id, product_id, title, manage_inventory, allow_backorder) values ('eighth', 'p', '3.5g', true, false), ('ounce', 'p', '1oz', true, false);
      insert into product_variant_price_set (variant_id, price_set_id) values ('eighth', 'ps_eighth'), ('ounce', 'ps_ounce');
      insert into price (id, price_set_id, amount, currency_code, rules_count) values ('base_eighth', 'ps_eighth', 20, 'usd', 0), ('base_ounce', 'ps_ounce', 120, 'usd', 0);
      insert into inventory_item (id) values ('pool');
      insert into product_variant_inventory_item (variant_id, inventory_item_id, required_quantity) values ('eighth', 'pool', 7), ('ounce', 'pool', 56);
      insert into inventory_level (inventory_item_id, location_id, stocked_quantity, reserved_quantity) values ('pool', 'loc_a', 7, 0), ('pool', 'loc_b', 56, 0);
    `)
    return { db, pg, close }
  } catch (error) {
    await close()
    throw error
  }
}
