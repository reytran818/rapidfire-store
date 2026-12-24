import { model } from "@medusajs/framework/utils"
import { ALL_EVENT_TYPES } from "../../../lib/visitor-tracking/validate"

// One row per tracked event. Never holds an email, name, address, phone, payment
// detail or search text: only paths (no query string), catalogue ids, typed
// parameters, keyed hashes of the IP and user agent, and (owner decision
// 2026-12-03) the raw IP address with its lookup key `ip_key` (join to `ip_info`). `login` and `signup` are written by the
// server when it links a visitor to a customer; a browser cannot send them.
// A `purchase` row is checked against the real order and is unique per order.
// Source columns are filled only on the first page view of a session
// (`landing`), so sessions can be grouped by where they came from.
const VisitorEvent = model
  .define("visitor_event", {
    id: model.text().primaryKey(),
    visitor_id: model.text(),
    session_id: model.text().nullable(),
    // Client-chosen id, unique per visitor: a retried beacon is ignored.
    event_key: model.text().nullable(),
    type: model.enum([...ALL_EVENT_TYPES]),
    path: model.text().nullable(),
    occurred_at: model.dateTime(),
    landing: model.boolean().default(false),
    utm_source: model.text().nullable(),
    utm_medium: model.text().nullable(),
    utm_campaign: model.text().nullable(),
    referrer_host: model.text().nullable(),
    product_id: model.text().nullable(),
    variant_id: model.text().nullable(),
    order_id: model.text().nullable(),
    quantity: model.number().nullable(),
    // Purchase only: the order total from the order itself, major units.
    value: model.float().nullable(),
    currency_code: model.text().nullable(),
    // Search: result bucket ("0", "1-5", "6+"). Checkout: nothing.
    detail: model.text().nullable(),
    ip_hash: model.text().nullable(),
    ua_hash: model.text().nullable(),
    country: model.text().nullable(),
    region: model.text().nullable(),
    city: model.text().nullable(),
    // Whitelisted typed parameters per event type (validate.ts EVENT_PARAMS).
    params: model.json().nullable(),
    // The shopper's public IP from the trusted proxy chain (client-ip.ts), kept raw (owner decision 2026-12-03).
    ip: model.text().nullable(),
    // Lookup key of `ip` (the IPv4 itself or the IPv6 /64); join key to ip_info.ip_key. Null when never looked up.
    ip_key: model.text().nullable(),
    // device_location only: the point the visitor shared by tapping "Use my location".
    latitude: model.float().nullable(),
    longitude: model.float().nullable(),
    accuracy_m: model.float().nullable(),
  })
  .indexes([
    { on: ["visitor_id", "occurred_at"] },
    { on: ["occurred_at"] },
    { on: ["type", "occurred_at"] },
    { on: ["session_id"] },
    { on: ["product_id"] },
    { on: ["ip_key"] },
    // NULLs never collide in a unique index, so events without a key or an order stay free.
    { on: ["visitor_id", "event_key"], unique: true },
    { on: ["order_id"], unique: true, where: { type: "purchase" } },
  ])

export default VisitorEvent
