import { model } from "@medusajs/framework/utils"

// An explicit staff decision: from now on this person ships on `to_account_id` (retiring an account, or cleaning up a
// customer whose orders went out on two accounts). person_keys are "kind:value" keys (customer ids and match digests).
const ShippingReassignment = model.define("shipping_reassignment", {
  id: model.id({ prefix: "shprea" }).primaryKey(),
  person_keys: model.json(),
  customer_ids: model.json(),
  /** Id of the HMAC key the digests in person_keys were made with. Null = old unkeyed digests. */
  match_key_id: model.text().nullable(),
  from_account_id: model.text().nullable(),
  to_account_id: model.text(),
  reason: model.text(),
  created_by: model.text().nullable(),
  /** Set when this row is written; cleared once its customers' links match the rows. Still set = links need repair. */
  links_pending_at: model.dateTime().nullable(),
})

export default ShippingReassignment
