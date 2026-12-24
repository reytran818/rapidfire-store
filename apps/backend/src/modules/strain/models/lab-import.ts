import { model } from "@medusajs/framework/utils"

// One row per lab-data bulk upload. A preview creates it with status
// "previewed" (the parsed rows and diff are kept so Apply can re-check them
// without trusting the browser); Apply fills `changes` with the before/after
// values of every product it touched, which is what Roll back reads.
const LabImport = model.define("lab_import", {
  id: model.id({ prefix: "labimp" }).primaryKey(),
  file_name: model.text(),
  file_type: model.enum(["csv", "xlsx"]),
  status: model.enum([
    "previewed",
    "applying",
    "applied",
    "failed",
    "rolled_back",
  ]),
  created_by: model.text().nullable(),
  applied_by: model.text().nullable(),
  applied_at: model.dateTime().nullable(),
  rolled_back_by: model.text().nullable(),
  rolled_back_at: model.dateTime().nullable(),
  // { total, matched, unmatched, with_errors, with_warnings, applied, skipped, unchanged }
  counts: model.json().default({}),
  // Preview rows: row number, matched product, normalised values, issues.
  rows: model.json().default({}),
  // Applied changes: [{ product_id, strain_profile_id, created, before, after }]
  changes: model.json().nullable(),
  // Roll back outcome: [{ product_id, status, fields }]
  rollback_report: model.json().nullable(),
  error: model.text().nullable(),
})

export default LabImport
