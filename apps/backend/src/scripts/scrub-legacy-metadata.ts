import {
  ExecArgs,
  ICustomerModuleService,
  IOrderModuleService,
} from "@medusajs/framework/types"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import {
  scrubCustomerMetadata,
  scrubOrderMetadata,
} from "../lib/convex-export"
import { LOYALTY_MODULE } from "../modules/loyalty"
import type LoyaltyModuleService from "../modules/loyalty/service"

// One-off, idempotent cleanup for data written by earlier versions of the
// Convex importers. Run it once against any database imported before the
// metadata whitelist existed; running it again changes nothing.
//
// 1. Orders (metadata.legacy_order_id): removes non-whitelisted keys from
//    metadata.legacy_payment and legacy_shipping (staff identity, gateway
//    session and payment link, payer wallet, ...) and drops legacy_courier and
//    legacy_internal. These fields were readable by the customer through the
//    store API. The source of truth is the export; re-run the orders import
//    with CONVEX_IMPORT_INTERNAL_NOTES=true to get them as a staff-only file.
// 2. Customers (metadata.legacy_user_id): removes legacy_fid and
//    membership.contact from customer.metadata, after copying them to the
//    loyalty account's metadata.legacy_internal (staff-only, never returned by
//    the store loyalty route), so nothing is lost.
// 3. Loyalty: store_credit_cents is canonical; sets the deprecated
//    points_balance mirror to ROUND(credit / 100) where it differs and reports
//    (read-only) any account whose credit differs from its ledger sum.
//
// SCRUB_DRY_RUN=true reports counts without writing. Output is counts and ids
// only, never customer data.
//
// Usage:
//   npx medusa exec ./src/scripts/scrub-legacy-metadata.ts

const DRY_RUN = process.env.SCRUB_DRY_RUN === "true"

// Module-level metadata updates MERGE at the top level (nested objects are
// replaced wholesale) and Medusa's mergeMetadata deletes any key whose value is
// the empty string (node_modules/@medusajs/utils/dist/common/merge-metadata.js,
// called from MedusaInternalService.update). So the scrub is ONE write per
// record: a patch holding the changed top-level values plus "" for each removed
// key. There is no window in which the record's metadata is empty, so a crash
// cannot strip legacy_user_id / legacy_order_id; a rerun simply redoes the patch.
export function buildMetadataPatch(
  original: Record<string, unknown> | null | undefined,
  scrubbed: Record<string, unknown>
): Record<string, unknown> {
  const before = original ?? {}
  const patch: Record<string, unknown> = {}
  for (const key of Object.keys(before)) {
    if (!(key in scrubbed)) {
      patch[key] = ""
    }
  }
  for (const [key, value] of Object.entries(scrubbed)) {
    if (JSON.stringify(before[key]) !== JSON.stringify(value)) {
      patch[key] = value
    }
  }
  return patch
}

export default async function scrubLegacyMetadata({ container }: ExecArgs) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const orderModule: IOrderModuleService = container.resolve(Modules.ORDER)
  const customerModule: ICustomerModuleService = container.resolve(Modules.CUSTOMER)
  const loyalty: LoyaltyModuleService = container.resolve(LOYALTY_MODULE)

  logger.info(`scrub-legacy-metadata${DRY_RUN ? " (dry run)" : ""}`)

  // --- orders ------------------------------------------------------------------
  const orders = await orderModule.listOrders(
    {},
    { select: ["id", "metadata"], take: null }
  )
  const removedOrderKeys = new Map<string, number>()
  let ordersChanged = 0
  let importedOrders = 0
  for (const order of orders) {
    if (typeof order.metadata?.legacy_order_id !== "string") {
      continue
    }
    importedOrders += 1
    const scrubbed = scrubOrderMetadata(order.metadata)
    if (!scrubbed.changed) {
      continue
    }
    ordersChanged += 1
    scrubbed.removed.forEach((k) => removedOrderKeys.set(k, (removedOrderKeys.get(k) ?? 0) + 1))
    if (!DRY_RUN) {
      await orderModule.updateOrders(order.id, {
        metadata: buildMetadataPatch(order.metadata, scrubbed.metadata),
      })
    }
  }

  // --- customers ---------------------------------------------------------------
  const customers = await customerModule.listCustomers(
    {},
    { select: ["id", "metadata"], take: null }
  )
  const accounts = await loyalty.listLoyaltyAccounts(
    {},
    { select: ["id", "customer_id", "metadata"], take: null }
  )
  const accountByCustomer = new Map(accounts.map((a) => [a.customer_id, a]))
  const removedCustomerKeys = new Map<string, number>()
  let customersChanged = 0
  let importedCustomers = 0
  let internalMoved = 0
  for (const customer of customers) {
    if (typeof customer.metadata?.legacy_user_id !== "string") {
      continue
    }
    importedCustomers += 1
    const scrubbed = scrubCustomerMetadata(customer.metadata)
    if (!scrubbed.changed) {
      continue
    }
    customersChanged += 1
    scrubbed.removed.forEach((k) => removedCustomerKeys.set(k, (removedCustomerKeys.get(k) ?? 0) + 1))

    const account = accountByCustomer.get(customer.id)
    const internalEntries = Object.entries(scrubbed.internal)
    if (internalEntries.length && !account) {
      // Never drop data that has nowhere to go.
      logger.warn(`customer ${customer.id}: no loyalty account to keep staff-only fields, left unchanged`)
      customersChanged -= 1
      continue
    }
    if (!DRY_RUN) {
      if (account && internalEntries.length) {
        const existing = (account.metadata?.legacy_internal ?? {}) as Record<string, unknown>
        const merged = { ...existing }
        for (const [key, value] of internalEntries) {
          if (merged[key] == null) {
            merged[key] = value
          }
        }
        await loyalty.updateLoyaltyAccounts({
          id: account.id,
          metadata: { ...(account.metadata ?? {}), legacy_internal: merged },
        })
        internalMoved += 1
      }
      await customerModule.updateCustomers(customer.id, {
        metadata: buildMetadataPatch(customer.metadata, scrubbed.metadata),
      })
    }
  }

  // --- loyalty -----------------------------------------------------------------
  const mirrorFixed = DRY_RUN ? [] : await loyalty.syncPointsMirror()
  const drift = await loyalty.findLedgerDrift()

  const fmt = (m: Map<string, number>) =>
    [...m.entries()].map(([k, v]) => `${k}=${v}`).join(", ") || "none"
  logger.info("--- scrub-legacy-metadata summary ---")
  logger.info(`orders:    ${importedOrders} imported, ${ordersChanged} ${DRY_RUN ? "would change" : "changed"}`)
  logger.info(`  removed keys (order count): ${fmt(removedOrderKeys)}`)
  logger.info(`customers: ${importedCustomers} imported, ${customersChanged} ${DRY_RUN ? "would change" : "changed"}`)
  logger.info(`  removed keys (customer count): ${fmt(removedCustomerKeys)}`)
  logger.info(`  staff-only fields moved to loyalty legacy_internal: ${internalMoved}`)
  logger.info(`loyalty:   ${mirrorFixed.length} points_balance mirrors set to ROUND(credit / 100)`)
  logger.info(
    `  accounts whose store_credit_cents differs from the ledger sum: ${drift.length}` +
      (drift.length ? ` (ids: ${drift.map((d) => d.id).join(", ")})` : "")
  )
}
