import { model } from "@medusajs/framework/utils"

// One row per lookup key seen by the event store: the ipinfo cache and its queue. The key is an IPv4 address, or
// an IPv6 /64 ("2606:4700:4700:0::/64"): one lookup serves the whole /64 (lib/visitor-tracking/ip-info.ts).
// Written only by ip-info.ts. A row is created `pending` when an event first carries the address and is looked up
// in the background (never on the request path), at most once per 30 days per key (a done row is looked up again
// only when it was seen after its last lookup is 30 days old). A failure stays `pending` with a growing cool-off
// (next_attempt_at, the negative cache). Private, reserved and bogon addresses never get a row.
// Events join on visitor_event.ip_key = ip_info.ip_key.
const IpInfo = model
  .define("ip_info", {
    id: model.text().primaryKey(),
    ip_key: model.text(),
    // pending | fetching | done
    status: model.text().default("pending"),
    attempts: model.number().default(0),
    next_attempt_at: model.dateTime().nullable(),
    claimed_at: model.dateTime().nullable(),
    fetched_at: model.dateTime().nullable(),
    last_seen_at: model.dateTime().nullable(),
    city: model.text().nullable(),
    region: model.text().nullable(),
    country: model.text().nullable(),
    postal: model.text().nullable(),
    latitude: model.float().nullable(),
    longitude: model.float().nullable(),
    timezone: model.text().nullable(),
    asn: model.text().nullable(),
    as_name: model.text().nullable(),
    as_domain: model.text().nullable(),
    as_type: model.text().nullable(),
    company_name: model.text().nullable(),
    company_domain: model.text().nullable(),
    company_type: model.text().nullable(),
    carrier_name: model.text().nullable(),
    carrier_mcc: model.text().nullable(),
    carrier_mnc: model.text().nullable(),
    is_vpn: model.boolean().nullable(),
    is_proxy: model.boolean().nullable(),
    is_tor: model.boolean().nullable(),
    is_relay: model.boolean().nullable(),
    is_hosting: model.boolean().nullable(),
    privacy_service: model.text().nullable(),
    is_anycast: model.boolean().nullable(),
    is_mobile: model.boolean().nullable(),
    // Field groups present in the last answer ("location,asn,privacy"); partial = an always-present group was missing.
    groups: model.text().nullable(),
    partial: model.boolean().default(false),
    // Failure kind only (timeout, rate_limited ...), never a message that could carry the token.
    error: model.text().nullable(),
  })
  .indexes([
    { on: ["ip_key"], unique: true },
    { on: ["status", "next_attempt_at"] },
    { on: ["country", "region", "city"] },
  ])

export default IpInfo
