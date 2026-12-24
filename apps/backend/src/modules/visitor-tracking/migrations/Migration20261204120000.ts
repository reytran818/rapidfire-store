import { Migration } from "@medusajs/framework/mikro-orm/migrations"

/** Read indexes only. No derived personal-data store and no retention or erasure changes. */
export class Migration20261204120000 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `create index if not exists "IDX_analytics_order_created" on "order" (created_at) include (id, version, shipping_address_id, currency_code) where deleted_at is null and not is_draft_order and status <> 'canceled'`
    )
    this.addSql(
      `create index if not exists "IDX_visitor_analytics_device" on visitor_event (visitor_id, occurred_at desc, id desc) include (latitude, longitude) where deleted_at is null and type = 'device_location'`
    )
    this.addSql(
      `create index if not exists "IDX_visitor_analytics_params" on visitor_event using gin (params jsonb_path_ops) where deleted_at is null`
    )
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "IDX_analytics_order_created"`)
    this.addSql(`drop index if exists "IDX_visitor_analytics_device"`)
    this.addSql(`drop index if exists "IDX_visitor_analytics_params"`)
  }
}
