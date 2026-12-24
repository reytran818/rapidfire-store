import {
  ExecArgs,
  IOrderModuleService,
  IPromotionModuleService,
} from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  ConvexCoupon,
  ConvexDeal,
  centsToAmount,
  msToDate,
  msToIso,
  openConvexExport,
} from "../lib/convex-export"

// Maps enabled, unexpired Convex coupons to Medusa promotions (manual code,
// order-level discount). Idempotent by promotion code: an existing promotion
// is left untouched, apart from raising its per-customer usage rows (below).
//
//   percentage      -> application_method percentage, order target
//   fixed_amount    -> application_method fixed (dollars), order target, usd
//   startsAt/expiresAt -> campaign starts_at/ends_at
//   usageLimit      -> campaign budget "usage" (used = timesRedeemed)
//   perUserLimit    -> campaign budget "use_by_attribute" on customer_id
//
// Per-customer usage carry-over: for a coupon whose only limit is perUserLimit,
// the budget would restart at 0 for everyone. Convex keeps no per-user
// redemption table, but every redemption is an order carrying the coupon code,
// so the imported orders (metadata.legacy_pricing.coupon_code) are counted per
// Medusa customer and written to the budget's per-customer usage rows. Every
// order with the code counts, cancelled ones included: that is how the old app
// counted (its timesRedeemed includes them). Rows are only raised, never
// lowered, so a re-run or real redemptions after launch are never overwritten.
// Needs import-convex-orders to have run first. A coupon that has BOTH a global
// and a per-customer limit keeps only the global limit (see below), so there is
// no per-customer count to carry; it is imported as a draft and reported.
//
// Medusa has no equivalent for a minimum subtotal, a cap on a percentage
// discount, or a coupon having both a global and a per-customer limit (a
// campaign holds one budget). A coupon that relies on one of those is still
// created but as a DRAFT with metadata.legacy_unmapped listing what was lost,
// so it cannot be redeemed more generously than before. Review them in admin.
// Deal bundles (convex `deals`) have no Medusa equivalent and are only listed.
//
// Usage:
//   CONVEX_EXPORT_PATH=/path/to/export.zip \
//     npx medusa exec ./src/scripts/import-convex-promotions.ts

const CURRENCY = "usd"

export default async function importConvexPromotions({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const promotions: IPromotionModuleService = container.resolve(Modules.PROMOTION)
  const orderModule: IOrderModuleService = container.resolve(Modules.ORDER)

  const exp = await openConvexExport()
  logger.info(`Convex export: ${exp.source}`)

  const coupons = await exp.readAll<ConvexCoupon>("coupons")
  const deals = exp.has("deals") ? await exp.readAll<ConvexDeal>("deals") : []
  const now = Date.now()

  // Imported orders per coupon code and Medusa customer.
  const redemptions = new Map<string, Map<string, number>>()
  let redemptionsWithoutCustomer = 0
  for (const o of await orderModule.listOrders(
    {},
    { select: ["id", "customer_id", "metadata"], take: null }
  )) {
    const pricing = o.metadata?.legacy_pricing as { coupon_code?: string | null } | undefined
    const code = pricing?.coupon_code?.trim().toUpperCase()
    if (!code) {
      continue
    }
    if (!o.customer_id) {
      redemptionsWithoutCustomer += 1
      continue
    }
    const perCustomer = redemptions.get(code) ?? new Map<string, number>()
    perCustomer.set(o.customer_id, (perCustomer.get(o.customer_id) ?? 0) + 1)
    redemptions.set(code, perCustomer)
  }

  // The generated CRUD methods of the promotion module's budget usage model are
  // not part of IPromotionModuleService, but the module exposes them.
  const usageApi = promotions as unknown as {
    listCampaignBudgetUsages(
      filters: Record<string, unknown>,
      config?: Record<string, unknown>
    ): Promise<Array<{ id: string; attribute_value: string; used: number | string }>>
    createCampaignBudgetUsages(
      data: Array<{ budget_id: string; attribute_value: string; used: number }>
    ): Promise<unknown>
    updateCampaignBudgetUsages(
      data: Array<{ id: string; used: number }>
    ): Promise<unknown>
  }

  const carryOver = {
    couponsWithPerCustomerBudget: [] as string[],
    customersCarried: 0,
    rowsRaised: 0,
    rowsAlreadyCurrent: 0,
    notCarried: [] as string[],
  }

  async function carryOverPerCustomerUsage(code: string, coupon: ConvexCoupon) {
    if (!coupon.perUserLimit) {
      return
    }
    if (coupon.usageLimit) {
      carryOver.notCarried.push(`${code}: overall limit kept, no per-customer budget to fill`)
      return
    }
    const [promotion] = await promotions.listPromotions(
      { code },
      { take: 1, relations: ["campaign", "campaign.budget"] }
    )
    const budget = promotion?.campaign?.budget
    if (!budget || budget.type !== "use_by_attribute") {
      carryOver.notCarried.push(`${code}: no per-customer budget on the promotion`)
      return
    }
    carryOver.couponsWithPerCustomerBudget.push(code)
    const counts = redemptions.get(code) ?? new Map<string, number>()
    if (!counts.size) {
      return
    }
    const rows = await usageApi.listCampaignBudgetUsages({ budget_id: budget.id })
    const byCustomer = new Map(rows.map((r) => [r.attribute_value, r]))
    const toCreate: Array<{ budget_id: string; attribute_value: string; used: number }> = []
    const toUpdate: Array<{ id: string; used: number }> = []
    for (const [customerId, count] of counts) {
      const row = byCustomer.get(customerId)
      if (!row) {
        toCreate.push({ budget_id: budget.id, attribute_value: customerId, used: count })
      } else if (Number(row.used) < count) {
        toUpdate.push({ id: row.id, used: count })
      } else {
        carryOver.rowsAlreadyCurrent += 1
      }
    }
    if (toCreate.length) {
      await usageApi.createCampaignBudgetUsages(toCreate)
    }
    if (toUpdate.length) {
      await usageApi.updateCampaignBudgetUsages(toUpdate)
    }
    carryOver.customersCarried += counts.size
    carryOver.rowsRaised += toCreate.length + toUpdate.length
  }

  const result = {
    created: [] as string[],
    createdDraft: [] as string[],
    existing: [] as string[],
    skippedDisabled: [] as string[],
    skippedExpired: [] as string[],
    unmapped: [] as string[],
    failed: [] as string[],
  }

  for (const coupon of coupons) {
    const code = coupon.code.trim().toUpperCase()
    if (!coupon.enabled) {
      result.skippedDisabled.push(code)
      continue
    }
    if (coupon.expiresAt && coupon.expiresAt < now) {
      result.skippedExpired.push(code)
      continue
    }

    try {
      const [found] = await promotions.listPromotions({ code }, { take: 1 })
      if (found) {
        result.existing.push(code)
        await carryOverPerCustomerUsage(code, coupon)
        continue
      }

      const unmapped: string[] = []
      if (coupon.minimumSubtotalCents) {
        unmapped.push(`minimum subtotal $${centsToAmount(coupon.minimumSubtotalCents).toFixed(2)}`)
      }
      if (coupon.discountType === "percentage" && coupon.maximumDiscountCents) {
        unmapped.push(`maximum discount $${centsToAmount(coupon.maximumDiscountCents).toFixed(2)}`)
      }
      if (coupon.usageLimit && coupon.perUserLimit) {
        unmapped.push(`per-customer limit ${coupon.perUserLimit} (kept the overall limit only)`)
      }

      let budget:
        | { type: "usage"; limit: number; used: number }
        | { type: "use_by_attribute"; limit: number; attribute: string }
        | undefined
      if (coupon.usageLimit) {
        budget = {
          type: "usage",
          limit: coupon.usageLimit,
          used: Math.min(coupon.timesRedeemed ?? 0, coupon.usageLimit),
        }
      } else if (coupon.perUserLimit) {
        budget = {
          type: "use_by_attribute",
          limit: coupon.perUserLimit,
          attribute: "customer_id",
        }
      }

      const startsAt = msToDate(coupon.startsAt)
      const endsAt = msToDate(coupon.expiresAt)
      const campaign =
        budget || startsAt || endsAt
          ? {
              name: `${code} (imported)`,
              campaign_identifier: `legacy-coupon-${code.toLowerCase()}`,
              description: coupon.description ?? coupon.name,
              starts_at: startsAt,
              ends_at: endsAt,
              ...(budget ? { budget } : {}),
            }
          : undefined

      const draft = unmapped.length > 0
      await promotions.createPromotions({
        code,
        type: "standard",
        status: draft ? "draft" : "active",
        is_automatic: false,
        is_tax_inclusive: false,
        application_method:
          coupon.discountType === "percentage"
            ? {
                type: "percentage",
                target_type: "order",
                allocation: "across",
                value: coupon.discountValue,
                currency_code: CURRENCY,
              }
            : {
                type: "fixed",
                target_type: "order",
                allocation: "across",
                value: centsToAmount(coupon.discountValue),
                currency_code: CURRENCY,
              },
        ...(campaign ? { campaign } : {}),
        metadata: {
          legacy_source: "convex",
          legacy_coupon_id: coupon._id,
          legacy_name: coupon.name,
          legacy_description: coupon.description ?? null,
          legacy_times_redeemed: coupon.timesRedeemed ?? 0,
          legacy_stackable: coupon.stackable ?? false,
          legacy_notes: coupon.notes ?? null,
          legacy_created_at: msToIso(coupon.createdAt) ?? null,
          legacy_unmapped: unmapped,
        },
      })
      if (draft) {
        result.createdDraft.push(code)
        result.unmapped.push(`${code}: ${unmapped.join("; ")}`)
      } else {
        result.created.push(code)
      }
      await carryOverPerCustomerUsage(code, coupon)
    } catch (error) {
      result.failed.push(`${code}: ${(error as Error).message}`)
    }
  }

  logger.info("--- import-convex-promotions summary ---")
  logger.info(`coupons in export:      ${coupons.length}`)
  logger.info(`created (active):       ${result.created.length} ${result.created.join(", ")}`)
  logger.info(`created as DRAFT:       ${result.createdDraft.length} ${result.createdDraft.join(", ")}`)
  logger.info(`already imported:       ${result.existing.length} ${result.existing.join(", ")}`)
  logger.info(`skipped (disabled):     ${result.skippedDisabled.length} ${result.skippedDisabled.join(", ")}`)
  logger.info(`skipped (expired):      ${result.skippedExpired.length} ${result.skippedExpired.join(", ")}`)
  if (result.unmapped.length) {
    logger.warn("coupon rules with no Medusa equivalent (imported as draft):")
    result.unmapped.forEach((u) => logger.warn(`  ${u}`))
  }
  logger.info(
    `per-customer usage:     ${carryOver.couponsWithPerCustomerBudget.length} coupon(s) with a per-customer budget ` +
      `(${carryOver.couponsWithPerCustomerBudget.join(", ") || "none"}): ${carryOver.customersCarried} customers had ` +
      `prior redemptions in imported orders, ${carryOver.rowsRaised} usage rows written/raised, ` +
      `${carryOver.rowsAlreadyCurrent} already current`
  )
  if (redemptionsWithoutCustomer) {
    logger.warn(
      `${redemptionsWithoutCustomer} coupon redemptions sit on orders without a customer and could not be carried over`
    )
  }
  carryOver.notCarried.forEach((n) =>
    logger.warn(`per-customer counts NOT carried over (restart at 0): ${n}`)
  )
  if (deals.length) {
    logger.warn(
      `deal bundles not imported (no Medusa equivalent): ${deals.length} ` +
        deals.map((d) => `${d.id} "${d.title}"${d.enabled ? "" : " [disabled]"}`).join(", ")
    )
  }
  result.failed.forEach((f) => logger.error(`  FAILED ${f}`))
}
