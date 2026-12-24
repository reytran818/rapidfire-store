import { model } from "@medusajs/framework/utils"

// Cannabis-specific product attributes carried over from the Convex
// `products` table. Linked 1:1 to a Medusa product (see src/links).
const StrainProfile = model.define("strain_profile", {
  id: model.id().primaryKey(),
  strain_type: model.text().nullable(),
  lineage: model.text().nullable(),
  tier: model.text().nullable(),
  base: model.text().nullable(),
  subcategory: model.text().nullable(),
  thc_percentage: model.float().nullable(),
  cbd_percentage: model.float().nullable(),
  potency_level: model.enum(["mild", "medium", "high"]).nullable(),
  potency_profile: model.text().nullable(),
  consumption: model.text().nullable(),
  effects: model.array().default([]),
  effects_source: model.enum(["staff", "ai_suggested"]).default("staff"),
  effects_suggested_at: model.dateTime().nullable(),
  effects_model: model.text().nullable(),
  terpenes: model.array().default([]),
  flavor_notes: model.array().default([]),
  brands: model.array().default([]),
  brand_collaborators: model.array().default([]),
  rating: model.float().nullable(),
  nose_rating: model.float().nullable(),
  limited: model.boolean().default(false),
  featured: model.boolean().default(false),
  on_sale: model.boolean().default(false),
  eligible_for_rewards: model.boolean().default(false),
  eligible_for_deals: model.boolean().default(false),
  is_vip_exclusive: model.boolean().default(false),
  batch_id: model.text().nullable(),
  legacy_id: model.text().unique().nullable(),

  // Lab (COA) data. Everything below is null until staff enter it from a
  // certificate of analysis; nothing is ever derived or filled in.
  // `potency_unit` says which family applies: percent (flower, vapes,
  // concentrates) or mg (edibles, tinctures, ...).
  potency_unit: model.enum(["percent", "mg"]).nullable(),
  thc_mg_per_unit: model.float().nullable(),
  cbd_mg_per_unit: model.float().nullable(),
  thc_mg_total: model.float().nullable(),
  cbd_mg_total: model.float().nullable(),
  total_cannabinoids_percentage: model.float().nullable(),
  lab_name: model.text().nullable(),
  // Calendar date of the lab test (stored as midnight UTC).
  lab_tested_at: model.dateTime().nullable(),
  lab_batch_id: model.text().nullable(),
  coa_url: model.text().nullable(),
  data_source: model.enum(["manual", "bulk_upload", "coa_ai"]).nullable(),
  // Admin user id of the last lab-data edit, and when it happened. These are
  // separate from the automatic `updated_at`, which changes on any edit.
  updated_by: model.text().nullable(),
  lab_updated_at: model.dateTime().nullable(),
  // Derived from the certificate facts by the lab writes (see lib/lab-data/agent-signals.ts isCoaBacked). Public.
  lab_certified: model.boolean().default(false),
})

export default StrainProfile
