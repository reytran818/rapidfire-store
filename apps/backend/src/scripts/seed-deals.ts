import { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { seedDealsAndFees } from "../lib/deals/seed"

// Creates the "Deals & fees" rows the admin page edits: settings (everything OFF), the six previous-app
// mix-and-match deals as DRAFTS, and the first-order free shipping promotion as a draft. Idempotent; never
// activates anything. FIRE20 stays a draft (owner decision).
//
//   npx medusa exec ./src/scripts/seed-deals.ts
export default async function seedDeals({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const r = await seedDealsAndFees(container)
  logger.info(
    `seed-deals: settings ${r.settings_created ? "created (all off)" : "already there"}; deals created ${r.deals_created.length} ` +
      `(${r.deals_created.join(", ") || "none"}), existing ${r.deals_existing.length}; first-order promotion ` +
      `${r.first_order_promotion.created ? "created" : "kept"} as ${r.first_order_promotion.status}; FIRE20 note ${r.fire20_note_added ? "added" : "already there"}`
  )
}
