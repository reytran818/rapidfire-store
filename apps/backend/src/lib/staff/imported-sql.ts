/**
 * SQL twin of `isImportedFacts` (order-views.ts): an order is imported history only when its custom display id equals
 * metadata.legacy_order_number AND metadata.legacy_order_id is a non-empty string.
 *
 * NULL-safe on purpose: with a missing metadata key the comparison is NULL, and a bare `not (... and NULL)` would be NULL
 * and silently drop a native order from the report. `is not true` turns "unknown" into "not imported".
 * Use as `and ${NOT_IMPORTED_SQL}` on the "order" table aliased `o`.
 */
export const NOT_IMPORTED_SQL = `((o.custom_display_id is not null and o.custom_display_id = o.metadata ->> 'legacy_order_number'
                   and jsonb_typeof(o.metadata -> 'legacy_order_id') = 'string' and btrim(o.metadata ->> 'legacy_order_id') <> '') is not true)`
