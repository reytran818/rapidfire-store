import { model } from "@medusajs/framework/utils"

// One row per browser (first-party visitor cookie). `id` is "vis_" + the 32 hex
// characters the browser generated, so events refer to it without a lookup.
// IP and user agent are stored ONLY as keyed hashes (HMAC-SHA256 with
// VISITOR_HASH_SECRET, truncated), never raw. `customer_id` is set server-side
// from the customer's auth token (src/lib/visitor-tracking/link.ts), never from
// a value the browser sends.
const Visitor = model
  .define("visitor", {
    id: model.text().primaryKey(),
    first_seen_at: model.dateTime(),
    last_seen_at: model.dateTime(),
    session_count: model.number().default(0),

    // First touch: the landing that created the visitor. Last touch: the most
    // recent landing that carried a campaign or an outside referrer.
    first_utm_source: model.text().nullable(),
    first_utm_medium: model.text().nullable(),
    first_utm_campaign: model.text().nullable(),
    first_utm_term: model.text().nullable(),
    first_utm_content: model.text().nullable(),
    first_referrer: model.text().nullable(),
    first_landing_path: model.text().nullable(),
    last_utm_source: model.text().nullable(),
    last_utm_medium: model.text().nullable(),
    last_utm_campaign: model.text().nullable(),
    last_utm_term: model.text().nullable(),
    last_utm_content: model.text().nullable(),
    last_referrer: model.text().nullable(),
    last_landing_path: model.text().nullable(),

    device_type: model.text().nullable(),
    browser: model.text().nullable(),
    os: model.text().nullable(),
    fingerprint_id: model.text().nullable(),
    ip_hash: model.text().nullable(),
    ua_hash: model.text().nullable(),
    // Last public IP seen (owner decision 2026-12-03) and its lookup key (join to ip_info.ip_key).
    ip: model.text().nullable(),
    ip_key: model.text().nullable(),

    country: model.text().nullable(),
    region: model.text().nullable(),
    city: model.text().nullable(),

    customer_id: model.text().nullable(),
    linked_at: model.dateTime().nullable(),
  })
  .indexes([
    { on: ["last_seen_at"] },
    { on: ["first_seen_at"] },
    { on: ["customer_id"] },
    { on: ["fingerprint_id"] },
  ])

export default Visitor
