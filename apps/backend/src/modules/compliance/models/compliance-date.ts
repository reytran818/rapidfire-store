import { model } from "@medusajs/framework/utils"

// A filing or licence deadline staff must not miss. STAFF ONLY: no module link, nothing in api/store, email to
// customers or the storefront reads it. Holds a title, a date and a short note, never a licence number or tax figure.
const ComplianceDate = model
  .define("compliance_date", {
    id: model.id({ prefix: "cmpd" }).primaryKey(),
    kind: model.enum(["sales_tax_filing", "licence_expiry", "licence_renewal", "other"]),
    title: model.text(),
    // YYYY-MM-DD, a calendar date with no time zone.
    due_date: model.text(),
    notes: model.text().nullable(),
    done: model.boolean().default(false),
    done_at: model.dateTime().nullable(),
    done_by: model.text().nullable(),
    created_by: model.text().nullable(),
  })
  .indexes([{ on: ["due_date"] }])

export default ComplianceDate
