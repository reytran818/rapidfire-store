import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { brandSlug } from "../lib/storefront-revalidation/brand-slug"

// Read-only: lists stored strain_profile brands that have no storefront page (wrong shape) or are not already
// lowercase, so staff can fix them. Prints brand values only, no customer data. Run: npx medusa exec ./src/scripts/check-brand-slugs.ts
export default async function checkBrandSlugs({ container }: ExecArgs) {
  const pg = container.resolve(ContainerRegistrationKeys.PG_CONNECTION)
  const rows = await pg.raw("select distinct b as brand from strain_profile, unnest(brands) b where deleted_at is null")
  const invalid: string[] = []
  const folded: string[] = []
  for (const { brand } of rows.rows as { brand: string }[]) {
    const slug = brandSlug(brand)
    if (!slug) invalid.push(brand)
    else if (slug !== brand) folded.push(brand)
  }
  console.log(`brands: ${rows.rows.length}, no page (invalid shape): ${invalid.length}, served lowercased: ${folded.length}`)
  for (const b of invalid) console.log(`INVALID ${JSON.stringify(b)}`)
  for (const b of folded) console.log(`FOLDED ${JSON.stringify(b)}`)
}
