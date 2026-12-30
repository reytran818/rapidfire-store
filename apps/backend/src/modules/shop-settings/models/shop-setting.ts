import { model } from "@medusajs/framework/utils"

// One row per business setting staff changed in Admin > Shop settings (key from lib/shop-settings/definitions.ts).
// No row = nothing changed: the server value or the default applies. The row keeps the value it replaced and when,
// so rules that must not surprise waiting customers (Cash App deadlines) can use both. Staff only: no link, nothing
// in api/store reads the table directly (the public shop-info route copies a fixed list of public keys).
const ShopSetting = model.define("shop_setting", {
  key: model.text().primaryKey(),
  value: model.json(),
  previous: model.json().nullable(),
  /** Counts saves of this key. A save names the version it read; a stale one is refused, never overwritten. */
  version: model.number().default(1),
  changed_at: model.dateTime(),
  updated_by: model.text().nullable(),
})

export default ShopSetting
