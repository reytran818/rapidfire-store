import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"
import { z } from "@medusajs/framework/zod"
import { parseOrThrow } from "../../../../../lib/affiliate/http"
import { assessDeal } from "../../../../../lib/deals/assess-deal"
import { loadCatalogForCategories, loadStoreContext } from "../../../../../lib/deals/catalog"
import { emitDealChanged } from "../../../../../lib/deals/revalidate"
import { type DealConfig, validateDealVariations } from "../../../../../lib/deals/config"
import { DEALS_MODULE } from "../../../../../modules/deals"
import type DealsModuleService from "../../../../../modules/deals/service"

const Body = z
  .object({
    status: z.enum(["draft", "active"]).optional(),
    title: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(500).nullable().optional(),
    max_per_strain: z.number().int().min(1).max(100).optional(),
    low_stock_threshold: z.number().int().min(0).max(1000).nullable().optional(),
    sort_order: z.number().int().min(0).max(1000).optional(),
    default_variation_index: z.number().int().min(0).max(10).optional(),
    variations: z.array(z.record(z.string(), z.unknown())).min(1).max(6).optional(),
  })
  .strict()

async function load(req: AuthenticatedMedusaRequest) {
  const service = req.scope.resolve(DEALS_MODULE) as DealsModuleService
  const [deal] = await service.listDeals({ id: req.params.id }, { take: 1 })
  if (!deal) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, "Deal not found")
  }
  return { service, deal }
}

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { deal } = await load(req)
  res.json({ deal })
}

// POST /admin/deals-fees/deals/:id: activate or draft a deal, or edit its text, limits and prices.
// The text passes the advertising screen and every fixed price is checked (more than $0, below the regular total); errors
// refuse the save, warnings (a saving above the configured maximum, flagged words) come back in `warnings`.
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { service, deal } = await load(req)
  const body = parseOrThrow(Body, req.body)
  const variations = body.variations ? validateDealVariations(body.variations) : undefined
  const next = {
    title: body.title ?? deal.title,
    description: body.description !== undefined ? body.description : deal.description,
    status: (body.status ?? deal.status) as DealConfig["status"],
    category_handles: (deal.category_handles ?? []) as unknown as string[],
    excluded: (deal.excluded ?? null) as unknown as DealConfig["excluded"],
    variations: (variations ?? deal.variations ?? []) as unknown as DealConfig["variations"],
  }
  // Putting a deal back to draft is always allowed (it is how staff take a bad deal down).
  const onlyDrafting = Object.keys(body).every((key) => key === "status") && next.status === "draft"
  let warnings: string[] = []
  if (!onlyDrafting) {
    const settings = await service.getSettings()
    const assessed = await assessDeal(next, {
      maxSavingPercent: settings.deal_max_saving_percent,
      loadCatalog: async (handles) => loadCatalogForCategories(req.scope, handles, await loadStoreContext(req.scope)),
    })
    if (assessed.errors.length) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, assessed.errors.join(" "))
    }
    warnings = assessed.warnings
  }
  const updated = await service.updateDeals({ id: deal.id, ...body, ...(variations ? { variations } : {}) } as never)
  await emitDealChanged(req.scope, deal.id)
  res.json({ deal: updated, warnings })
}
