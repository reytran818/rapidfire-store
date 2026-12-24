import type { ExecArgs } from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { access, mkdir, readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { buildRedirectMap, LegacyCatalog, RedirectCategory, RedirectHistory, RedirectProduct, renderNginxMap } from "./redirects/catalog-map"

async function readOptional<T>(file: string): Promise<T | undefined> {
  try { return JSON.parse(await readFile(file, "utf8")) as T } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw error
  }
}

// Read-only catalog queries. Never read customer, order, cart or payment entities.
// Run from apps/backend: npm exec medusa exec ./src/scripts/generate-old-site-redirects.ts
// Optional: -- --legacy-catalog <catalog-only-json>. Never pass a full export.
export default async function generateOldSiteRedirects({ container, args }: ExecArgs) {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const output = path.resolve(process.cwd(), "../storefront/src/lib/redirects/generated")
  await access(path.join(output, "../../../../package.json"))
  const collect = async <T>(entity: string, fields: string[]): Promise<T[]> => {
    const rows: T[] = []
    for (let skip = 0; ; skip += 500) {
      const { data } = await query.graph({ entity, fields, pagination: { skip, take: 500 } })
      rows.push(...data as T[])
      if (data.length < 500) return rows
    }
  }
  const products = await collect<RedirectProduct>("product", ["id", "handle", "status", "metadata", "categories.id", "categories.handle", "sales_channels.id", "strain_profile.brands"])
  const categories = await collect<RedirectCategory>("product_category", ["id", "handle", "is_active", "is_internal", "metadata"])
  const channelIndex = args.indexOf("--sales-channel")
  const stores = await container.resolve(Modules.STORE).listStores({}, { select: ["default_sales_channel_id"] })
  const channelId = channelIndex >= 0 ? args[channelIndex + 1] : stores[0]?.default_sales_channel_id
  if (!channelId) throw new Error("Specify the storefront sales channel with --sales-channel")
  const salesChannelIds = [channelId]
  const manifestIndex = args.indexOf("--legacy-catalog")
  let legacyCatalog: LegacyCatalog | undefined
  if (manifestIndex >= 0) {
    if (!args[manifestIndex + 1]) throw new Error("Missing catalog-only manifest filename")
    legacyCatalog = await readOptional<LegacyCatalog>(args[manifestIndex + 1])
    if (!legacyCatalog || !Array.isArray(legacyCatalog.products) || !Array.isArray(legacyCatalog.categories) || Object.keys(legacyCatalog).some((key) => !["products", "categories"].includes(key))) throw new Error("Expected a catalog-only products/categories manifest")
  }
  const previousHistory = await readOptional<RedirectHistory>(path.join(output, "history.json"))
  const result = buildRedirectMap({ products, categories, salesChannelIds: [...salesChannelIds], previousHistory, legacyCatalog })
  const nginx = renderNginxMap(result.redirects)
  await mkdir(output, { recursive: true })
  await writeFile(path.join(output, "redirects.json"), JSON.stringify(result.redirects, null, 2) + "\n")
  await writeFile(path.join(output, "history.json"), JSON.stringify(result.history, null, 2) + "\n")
  await writeFile(path.join(output, "redirects.nginx.conf"), nginx)
  logger.info(`old-site redirects: ${JSON.stringify(result.counts)}`)
}
