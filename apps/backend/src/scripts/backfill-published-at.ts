import { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { backfillAllPublishedAt, publishedAtWriter } from "../lib/catalog/published-at"

// The same backfill the `db:migrate` script `migration-scripts/backfill-published-at.ts` runs automatically; this
// copy is for a manual dry run or re-run. Dry run by default, output is counts only.
//
//   npx medusa exec ./src/scripts/backfill-published-at.ts            # counts only
//   npx medusa exec ./src/scripts/backfill-published-at.ts -- --confirm
export default async function backfillPublishedAt({ container, args }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const confirm = (args ?? []).includes("--confirm")
  const { seen, changed } = await backfillAllPublishedAt(
    container.resolve(Modules.PRODUCT) as never,
    publishedAtWriter(container.resolve(ContainerRegistrationKeys.PG_CONNECTION) as never),
    confirm
  )
  logger.info(`${confirm ? "Stamped" : "Would stamp"} ${changed} of ${seen} published products.`)
}
