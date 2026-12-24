import { model } from "@medusajs/framework/utils"

// One row (id "default"): what the ipinfo plan behind the current token returns, for plan detection and the admin
// health line. token_fingerprint is a short one-way digest of the token (a new token resets the plan knowledge);
// the token itself is never stored. plan = { fingerprint, answers, seen: { group: count }, refused: [group] }.
const IpLookupHealth = model.define("ip_lookup_health", {
  id: model.text().primaryKey(),
  token_fingerprint: model.text().nullable(),
  plan: model.json().nullable(),
  last_success_at: model.dateTime().nullable(),
  last_failure_at: model.dateTime().nullable(),
  last_failure_kind: model.text().nullable(),
})

export default IpLookupHealth
