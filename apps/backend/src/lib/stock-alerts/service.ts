import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type EmailLifecycleModuleService from "../../modules/email-lifecycle/service"
import {
  BACK_IN_STOCK_TEMPLATE,
  renderTemplate,
  STOCK_ALERT_CONFIRM_TEMPLATE,
} from "../../modules/email/templates"
import { type EmailRuntimeConfig } from "../email/config"
import { stockAlertConfirmUrl } from "../email/links"
import { normaliseEmail } from "../email/marketing-rules"
import { sendMarketingEmail } from "../email/marketing"
import { countRecentEmails } from "../email/throttle"
import { findPreference, findSuppression, lifecycleService } from "../email/preferences"
import { resolveTokenSecret, stockConfirmToken, verifyToken } from "../email/tokens"
import { type ResolverContainer } from "../email/send"
import { variantPurchasable } from "../inventory/low-stock/evaluate"
import { loadProductStock } from "../inventory/low-stock/run"
import { DAY_MS, isStockAlertLive, STOCK_ALERT_DAILY_LIMIT, STOCK_ALERT_MAX_PER_RUN, stockAlertExpiry } from "./rules"

// Back-in-stock requests ("Email me when it's back"). Everyone confirms the address through an emailed link first (Medusa does not verify account
// emails); a signed-in customer's request keeps their customer id. The one back-in-stock email per request is sent by notifyRestocked, which runs from
// the inventory subscriber and the 15-minute job. Every send goes through sendMarketingEmail (suppression list,
// the stock-alert switch, the unsubscribe footer), and the daily cap is counted from the notification module's rows.

type Svc = EmailLifecycleModuleService

export type StockAlertRow = {
  id: string
  email: string
  customer_id: string | null
  product_id: string
  variant_id: string
  status: "pending" | "active" | "sent" | "cancelled" | "expired"
  requested_at: Date | string
  confirmed_at: Date | string | null
  expires_at: Date | string | null
  notified_at: Date | string | null
}

export type VariantFact = {
  variant_id: string
  variant_title: string | null
  product_id: string
  product_title: string
  product_handle: string | null
  product_status: string
}

/** Catalog reads, injectable so the rules can be tested without the database. */
export type CatalogReads = {
  /** Per variant of the product: whole units that can be bought now (0 = sold out, null = unknown). */
  sellableSizes(container: ResolverContainer, productId: string): Promise<Map<string, number | null>>
  variantFacts(container: ResolverContainer, variantIds: string[]): Promise<Map<string, VariantFact>>
}

export const defaultCatalogReads: CatalogReads = {
  async sellableSizes(container, productId) {
    const { items } = await loadProductStock(container as { resolve<T = unknown>(key: string): T }, productId)
    // A variant that draws on several inventory items is limited by the scarcest one (no item overwrites another).
    return variantPurchasable(items)
  },
  async variantFacts(container, variantIds) {
    const out = new Map<string, VariantFact>()
    if (variantIds.length === 0) return out
    const query = container.resolve(ContainerRegistrationKeys.QUERY) as {
      graph(input: Record<string, unknown>): Promise<{ data: Array<Record<string, any>> }>
    }
    // Only a product the store's default sales channel sells has a fact: a de-listed product is unavailable here,
    // and with no default channel known nothing is confirmed (fail closed).
    const store = (await query.graph({ entity: "store", fields: ["default_sales_channel_id"], pagination: { take: 1 } })) as unknown as {
      data: Array<{ default_sales_channel_id?: string | null }>
    }
    const channelId = store.data[0]?.default_sales_channel_id
    if (!channelId) return out
    const { data } = await query.graph({
      entity: "product_variant",
      fields: ["id", "title", "product_id", "product.id", "product.title", "product.handle", "product.status", "product.sales_channels.id"],
      filters: { id: variantIds },
    })
    for (const row of data) {
      if (!row.product?.sales_channels?.some((c: { id: string }) => c.id === channelId)) continue
      out.set(row.id, {
        variant_id: row.id,
        variant_title: row.title ?? null,
        product_id: row.product?.id ?? row.product_id,
        product_title: row.product?.title ?? "",
        product_handle: row.product?.handle ?? null,
        product_status: row.product?.status ?? "",
      })
    }
    return out
  },
}

const PAGE = 500

/**
 * Reads EVERY row matching the filters, oldest request first, in stable pages. Rows are collected before any is
 * changed, so closing a row while the loop runs cannot shift the paging.
 */
export async function listAllStockAlerts(svc: Svc, filters: Record<string, unknown>, page: number = PAGE): Promise<StockAlertRow[]> {
  const out: StockAlertRow[] = []
  for (;;) {
    const batch = (await svc.listStockAlerts(filters, {
      take: page,
      skip: out.length,
      order: { requested_at: "ASC", id: "ASC" },
    })) as StockAlertRow[]
    out.push(...batch)
    if (batch.length < page) return out
  }
}

/**
 * What an anonymous caller is told. The answer never depends on whether an address is suppressed, already has a
 * request, asked recently or hit the confirmation cap, so the public route cannot be used to look addresses up.
 */
export function publicOutcome(outcome: RequestOutcome, signedIn: boolean): RequestOutcome {
  if (signedIn) return outcome
  // A genuine send failure ("not_sent") is NOT hidden: the shopper must know no mail is coming. It says nothing about the
  // address, because a suppressed address never reaches the send.
  return outcome === "suppressed" || outcome === "already_active" || outcome === "confirmation_pending" || outcome === "throttled"
    ? "confirmation_sent"
    : outcome
}

const brandOf = (config: EmailRuntimeConfig) => ({
  storefrontUrl: config.storefrontUrl,
  complianceFooter: config.complianceFooter,
  supportEmail: config.supportEmail,
})

export function productUrl(config: EmailRuntimeConfig, handle: string | null): string {
  return `${config.storefrontUrl}/us/products/${encodeURIComponent(handle ?? "")}`
}

const isDuplicate = (error: unknown) => /unique|duplicate|already exists/i.test((error as Error)?.message ?? "")

export type RequestOutcome =
  | "active"
  | "already_active"
  | "confirmation_sent"
  | "confirmation_pending"
  | "in_stock"
  | "unavailable"
  | "not_sent"
  | "suppressed"
  | "alerts_off"
  | "throttled"

/** Asks to be told when a sold-out variant is back. Never reveals whether an address has an account or is suppressed. */
export async function requestStockAlert(
  container: ResolverContainer,
  args: { variantId: string; email: string | null; customerId: string | null },
  config: EmailRuntimeConfig,
  now: number = Date.now(),
  reads: CatalogReads = defaultCatalogReads
): Promise<{ outcome: RequestOutcome; alertId?: string }> {
  const facts = (await reads.variantFacts(container, [args.variantId])).get(args.variantId)
  if (!facts || facts.product_status !== "published") {
    return { outcome: "unavailable" }
  }
  const sizes = await reads.sellableSizes(container, facts.product_id)
  // Only a size the store can say is sold out gets a request; anything else is buyable (or unknown) and needs none.
  if (sizes.get(args.variantId) !== 0) {
    return { outcome: "in_stock" }
  }
  const email = normaliseEmail(args.email ?? "")
  if (!email) {
    return { outcome: "unavailable" }
  }
  const svc = lifecycleService(container)
  const [existing] = await svc.listStockAlerts({ email, variant_id: args.variantId }, { take: 1 })
  const row = existing as StockAlertRow | undefined
  if (args.customerId) {
    // The customer's own switch (and an unsubscribe) is checked now, so "Saved" is never said about a request that
    // would be cancelled unseen at restock. It is their own address, so being plain about it reveals nothing.
    const [pref, suppressed] = await Promise.all([findPreference(svc, email), findSuppression(svc, email)])
    if (suppressed || pref?.stock_alerts === false) {
      return { outcome: "alerts_off" }
    }
  }
  if (row && isStockAlertLive(row, now)) {
    return { outcome: "already_active", alertId: row.id }
  }
  if (await findSuppression(svc, email)) {
    return { outcome: "suppressed" }
  }

  const stamp = new Date(now)

  // Everyone, signed in or not: a pending request, then one confirmation email. Medusa does not verify account emails, so an
  // account holder's address is no more proven than a guest's until its owner uses the link. A request made in the last day is not re-sent.
  if (row && row.status === "pending" && now - new Date(row.requested_at).getTime() < DAY_MS) {
    return { outcome: "confirmation_pending", alertId: row.id }
  }
  const askedRecently = await countRecentEmails(container, {
    to: email,
    templates: [STOCK_ALERT_CONFIRM_TEMPLATE],
    sinceMs: now - 3_600_000,
    cap: 3,
  })
  if (askedRecently >= 3) {
    return { outcome: "throttled" }
  }
  let alertId: string
  try {
    const values = { customer_id: args.customerId, status: "pending" as const, requested_at: stamp, confirmed_at: null, expires_at: null, notified_at: null }
    const saved = row
      ? await svc.updateStockAlerts({ id: row.id, ...values })
      : await svc.createStockAlerts({ email, product_id: facts.product_id, variant_id: args.variantId, ...values })
    alertId = (saved as { id: string }).id
  } catch (error) {
    if (!isDuplicate(error)) throw error
    return { outcome: "confirmation_pending" }
  }

  const token = stockConfirmToken(alertId, now, resolveTokenSecret(), now)
  const sent = await sendMarketingEmail(
    container,
    {
      to: email,
      kind: "requested_notice",
      template: STOCK_ALERT_CONFIRM_TEMPLATE,
      idempotencyKey: `${STOCK_ALERT_CONFIRM_TEMPLATE}:${alertId}:${now}`,
      trigger: "stock_alert.confirm",
      resource: { type: "stock_alert", id: alertId },
      reason: "You asked us to email you when this item is back in stock.",
      hasAccount: false,
      source: "stock_alert",
      render: (footer) =>
        renderTemplate(
          {
            template: STOCK_ALERT_CONFIRM_TEMPLATE,
            data: {
              firstName: null,
              productTitle: facts.product_title,
              sizeLabel: facts.variant_title,
              confirmUrl: stockAlertConfirmUrl(config, token),
              expiresInDays: 7,
              marketing: footer,
            },
          },
          brandOf(config)
        ),
    },
    config
  )
  if (sent.status === "sent") return { outcome: "confirmation_sent", alertId }
  // Closed in the meantime for this address (a race with an unsubscribe): same neutral answer as a suppressed address.
  if (sent.status === "skipped" && (sent.reason === "suppressed" || sent.reason === "alerts_off")) {
    await svc.updateStockAlerts({ id: alertId, status: "cancelled" })
    return { outcome: "suppressed" }
  }
  // The mail did not go out (provider off, failure, production blocker). Nothing is waiting on a link that was never
  // sent, so the row is closed and the shopper can simply ask again.
  await svc.updateStockAlerts({ id: alertId, status: "cancelled" })
  return { outcome: "not_sent", alertId }
}

export type ConfirmOutcome = "confirmed" | "already_active" | "invalid" | "expired" | "superseded" | "suppressed" | "unknown"

/** The guest's confirmation link. A link from an older request for the same address and item never confirms a newer one. */
export async function confirmStockAlert(
  container: ResolverContainer,
  token: unknown,
  now: number = Date.now()
): Promise<{ outcome: ConfirmOutcome; alertId?: string }> {
  const checked = verifyToken(token, "stock", resolveTokenSecret(), now)
  if (!checked.ok) {
    return { outcome: checked.reason === "expired" ? "expired" : "invalid" }
  }
  const svc = lifecycleService(container)
  const [found] = await svc.listStockAlerts({ id: checked.payload.i }, { take: 1 })
  const row = found as StockAlertRow | undefined
  if (!row) return { outcome: "unknown" }
  if (isStockAlertLive(row, now)) return { outcome: "already_active", alertId: row.id }
  const stamp = Math.floor(new Date(row.requested_at).getTime() / 1000)
  if (row.status !== "pending" || stamp !== checked.payload.t) return { outcome: "superseded" }
  if (await findSuppression(svc, row.email)) return { outcome: "suppressed" }
  await svc.updateStockAlerts({
    id: row.id,
    status: "active",
    confirmed_at: new Date(now),
    expires_at: stockAlertExpiry(now),
  })
  return { outcome: "confirmed", alertId: row.id }
}

export type NotifySummary = {
  checked: number
  sent: number
  held: number
  cancelled: number
  expired: number
}

/**
 * Sends the one back-in-stock email for every live request whose size is buyable now, then closes the request.
 * A request is held (not sent, not closed) when the address has reached its daily cap or the send could not go
 * out (no provider, a failure, or the production postal address is not set yet). It is cancelled when the address
 * is suppressed or the customer turned stock alerts off. Requests past their lifetime are expired.
 */
export async function notifyRestocked(
  container: ResolverContainer,
  config: EmailRuntimeConfig,
  now: number = Date.now(),
  reads: CatalogReads = defaultCatalogReads,
  options: { maxPerRun?: number } = {}
): Promise<NotifySummary> {
  const maxPerRun = options.maxPerRun ?? STOCK_ALERT_MAX_PER_RUN
  const svc = lifecycleService(container)
  const summary: NotifySummary = { checked: 0, sent: 0, held: 0, cancelled: 0, expired: 0 }

  const overdue = await listAllStockAlerts(svc, { status: "active", expires_at: { $lte: new Date(now) } })
  for (const row of overdue) {
    await svc.updateStockAlerts({ id: row.id, status: "expired" })
    summary.expired += 1
  }
  const stalePending = await listAllStockAlerts(svc, { status: "pending", requested_at: { $lte: new Date(now - 7 * DAY_MS) } })
  for (const row of stalePending) {
    await svc.updateStockAlerts({ id: row.id, status: "expired" })
    summary.expired += 1
  }

  const live = await listAllStockAlerts(svc, { status: "active", expires_at: { $gt: new Date(now) } })
  summary.checked = live.length
  if (live.length === 0) return summary

  const facts = await reads.variantFacts(container, [...new Set(live.map((r) => r.variant_id))])
  const sizesByProduct = new Map<string, Map<string, number | null>>()
  for (const row of live) {
    const fact = facts.get(row.variant_id)
    if (!fact || fact.product_status !== "published") {
      summary.held += 1
      continue
    }
    if (!sizesByProduct.has(fact.product_id)) {
      sizesByProduct.set(fact.product_id, await reads.sellableSizes(container, fact.product_id))
    }
    const units = sizesByProduct.get(fact.product_id)!.get(row.variant_id)
    if (typeof units !== "number" || units <= 0) {
      summary.held += 1
      continue
    }
    // At most `maxPerRun` emails per run (the job runs every 15 minutes): the rest wait for the next run. This is what keeps
    // the burst small when staff switch back-in-stock emails on again after a long time off (every request was held meanwhile).
    if (summary.sent >= maxPerRun) {
      summary.held += 1
      continue
    }
    const sentToday = await countRecentEmails(container, {
      to: row.email,
      templates: [BACK_IN_STOCK_TEMPLATE],
      sinceMs: now - DAY_MS,
      cap: STOCK_ALERT_DAILY_LIMIT,
    })
    if (sentToday >= STOCK_ALERT_DAILY_LIMIT) {
      summary.held += 1
      continue
    }

    const confirmedMs = new Date(row.confirmed_at ?? row.requested_at).getTime()
    const result = await sendMarketingEmail(
      container,
      {
        to: row.email,
        kind: "requested_notice",
        template: BACK_IN_STOCK_TEMPLATE,
        idempotencyKey: `${BACK_IN_STOCK_TEMPLATE}:${row.id}:${confirmedMs}`,
        trigger: "stock_alert.restocked",
        resource: { type: "stock_alert", id: row.id },
        reason: "You asked us to tell you when this item was back in stock.",
        customerId: row.customer_id,
        hasAccount: Boolean(row.customer_id),
        source: "stock_alert",
        render: (footer) =>
          renderTemplate(
            {
              template: BACK_IN_STOCK_TEMPLATE,
              data: {
                firstName: null,
                productTitle: fact.product_title,
                sizeLabel: fact.variant_title,
                productUrl: productUrl(config, fact.product_handle),
                marketing: footer,
              },
            },
            brandOf(config)
          ),
      },
      config
    )
    // "duplicate" means an earlier run already sent this exact message (its key is stable) but could not close the
    // row: the email is out, so close the request now instead of holding it until it expires.
    if (result.status === "sent" || (result.status === "skipped" && result.reason === "duplicate")) {
      await svc.updateStockAlerts({ id: row.id, status: "sent", notified_at: new Date(now) })
      summary.sent += 1
    } else if (result.status === "skipped" && (result.reason === "suppressed" || result.reason === "alerts_off")) {
      await svc.updateStockAlerts({ id: row.id, status: "cancelled" })
      summary.cancelled += 1
    } else {
      summary.held += 1
    }
  }
  return summary
}
