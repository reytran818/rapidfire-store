import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { renderTemplate, REORDER_REMINDER_TEMPLATE } from "../../modules/email/templates"
import { isPaidOrder } from "../recommendations/orders"
import { type EmailRuntimeConfig } from "../email/config"
import { normaliseEmail } from "../email/marketing-rules"
import { sendMarketingEmail } from "../email/marketing"
import { findSuppression, lifecycleService } from "../email/preferences"
import { type ResolverContainer } from "../email/send"
import { countRecentEmails } from "../email/throttle"
import { loadProductStock } from "../inventory/low-stock/run"
import { DAY_MS, REORDER_COOLDOWN_DAYS, REORDER_MAX_INTERVAL_DAYS } from "./rules"
import { pickReorderCandidate, type OrderFact } from "./reorder"
import { productUrl } from "./service"

// "Running low?" reminders for confirmed subscribers who buy the same product on a steady rhythm. Marketing:
// it goes only through sendMarketingEmail (confirmed consent, the reorder switch, suppression, the footer), it is off
// until the owner turns the switch on in the admin, and each customer gets at most one per REORDER_COOLDOWN_DAYS.
// Nothing is sent for a product outside the store channel, sold out or unpublished, or for a cancelled or unpaid order.

export type ReorderSummary = {
  status: "disabled" | "ran"
  checked: number
  sent: number
  skipped: Record<string, number>
}

type OrderRead = {
  id: string
  status: string
  created_at: Date | string
  custom_display_id?: number | string | null
  metadata?: Record<string, unknown> | null
  payment_collections?: Array<{ status?: string | null }>
  items?: Array<{ product_id?: string | null; variant_id?: string | null }>
}

export const ORDER_PAGE = 200

export const defaultOrderFacts = async (container: ResolverContainer, customerId: string): Promise<OrderFact[]> => {
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as {
    graph(input: Record<string, unknown>): Promise<{ data: OrderRead[] }>
  }
  // Every order, oldest first, in stable pages: a rhythm read from an arbitrary subset would be wrong.
  const data: OrderRead[] = []
  for (let skip = 0; ; skip += ORDER_PAGE) {
    const page = (
      await query.graph({
        entity: "order",
        fields: ["id", "custom_display_id", "status", "created_at", "metadata", "payment_collections.status", "items.product_id", "items.variant_id"],
        filters: { customer_id: customerId },
        pagination: { take: ORDER_PAGE, skip, order: { created_at: "ASC", id: "ASC" } },
      })
    ).data
    data.push(...page)
    if (page.length < ORDER_PAGE) break
  }
  return data.map((order) => ({
    status: order.status,
    paid: isPaidOrder(order),
    placedAtMs: new Date(order.created_at).getTime(),
    lines: (order.items ?? [])
      .filter((item): item is { product_id: string; variant_id?: string | null } => Boolean(item.product_id))
      .map((item) => ({ productId: item.product_id, variantId: item.variant_id ?? null })),
  }))
}

export type OrderTally = { total: number; recent: number }

/**
 * Per customer: how many orders (any status) and how many since a time. One query for a whole page of subscribers, ids and
 * dates only, so customers who cannot be due are skipped without reading their lines.
 */
export const defaultOrderCounts = async (
  container: ResolverContainer,
  customerIds: string[],
  sinceMs: number = 0
): Promise<Map<string, OrderTally>> => {
  const out = new Map<string, OrderTally>()
  if (customerIds.length === 0) return out
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as {
    graph(input: Record<string, unknown>): Promise<{ data: Array<{ customer_id?: string | null; created_at?: Date | string }> }>
  }
  const PAGE = 1000
  for (let skip = 0; ; skip += PAGE) {
    const { data } = await query.graph({
      entity: "order",
      fields: ["id", "customer_id", "created_at"],
      filters: { customer_id: customerIds },
      pagination: { take: PAGE, skip, order: { id: "ASC" } },
    })
    for (const row of data) {
      if (!row.customer_id) continue
      const tally = out.get(row.customer_id) ?? { total: 0, recent: 0 }
      tally.total += 1
      if (row.created_at && new Date(row.created_at).getTime() >= sinceMs) tally.recent += 1
      out.set(row.customer_id, tally)
    }
    if (data.length < PAGE) return out
  }
}

export const PREFERENCE_PAGE = 500

type PrefRow = { id: string; email: string; customer_id: string | null }

/** Every confirmed subscriber with the reorder switch on, in stable id order, page by page. */
export async function* subscriberPages(svc: { listEmailPreferences: (...a: any[]) => Promise<unknown> }, size: number = PREFERENCE_PAGE) {
  for (let skip = 0; ; skip += size) {
    const page = (await svc.listEmailPreferences(
      { marketing: "confirmed", reorder_reminders: true },
      { take: size, skip, order: { id: "ASC" } }
    )) as PrefRow[]
    if (page.length > 0) yield page
    if (page.length < size) return
  }
}

async function productsById(container: ResolverContainer, ids: string[]) {
  const out = new Map<string, { title: string; handle: string | null; status: string }>()
  if (ids.length === 0) return out
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as {
    graph(input: Record<string, unknown>): Promise<{ data: Array<{ id: string; title: string; handle: string | null; status: string; sales_channels?: Array<{ id: string }> }> }>
  }
  const store = await query.graph({ entity: "store", fields: ["default_sales_channel_id"], pagination: { take: 1 } }) as unknown as {
    data: Array<{ default_sales_channel_id?: string | null }>
  }
  const channelId = store.data[0]?.default_sales_channel_id
  if (!channelId) return out
  const { data } = await query.graph({ entity: "product", fields: ["id", "title", "handle", "status", "sales_channels.id"], filters: { id: ids } })
  for (const p of data) {
    if (p.sales_channels?.some((c) => c.id === channelId)) out.set(p.id, { title: p.title, handle: p.handle, status: p.status })
  }
  return out
}

const laDate = (ms: number) =>
  new Date(ms).toLocaleDateString("en-US", { timeZone: "America/Los_Angeles", month: "long", day: "numeric", year: "numeric" })

export async function runReorderReminders(
  container: ResolverContainer,
  config: EmailRuntimeConfig,
  now: number = Date.now(),
  deps: {
    orderFacts?: (container: ResolverContainer, customerId: string) => Promise<OrderFact[]>
    orderCounts?: (container: ResolverContainer, customerIds: string[], sinceMs?: number) => Promise<Map<string, OrderTally>>
    pageSize?: number
    sellableSizes?: (container: ResolverContainer, productId: string) => Promise<Map<string, number | null>>
  } = {}
): Promise<ReorderSummary> {
  const svc = lifecycleService(container)
  const settings = await svc.getSettings()
  if (!settings.reorder_reminders_enabled) {
    return { status: "disabled", checked: 0, sent: 0, skipped: {} }
  }
  const orderFacts = deps.orderFacts ?? defaultOrderFacts
  const sellableSizes =
    deps.sellableSizes ??
    (async (c: ResolverContainer, productId: string) => {
      const out = new Map<string, number | null>()
      const { items } = await loadProductStock(c as { resolve<T = unknown>(key: string): T }, productId)
      for (const item of items) for (const size of item.sizes) {
        const units = size.purchasable_units
        const next = typeof units === "number" && Number.isFinite(units) ? units : null
        const before = out.get(size.variant_id)
        // A kit is only as available as its scarcest component; an unknown component stays unknown.
        out.set(size.variant_id, before === undefined ? next : before === null || next === null ? null : Math.min(before, next))
      }
      return out
    })

  const orderCounts = deps.orderCounts ?? defaultOrderCounts
  const summary: ReorderSummary = { status: "ran", checked: 0, sent: 0, skipped: {} }
  const skip = (reason: string) => {
    summary.skipped[reason] = (summary.skipped[reason] ?? 0) + 1
  }

  for await (const page of subscriberPages(svc as never, deps.pageSize)) {
  // A reminder needs a rhythm of at least two purchases whose median gap is at most REORDER_MAX_INTERVAL_DAYS, and it is
  // sent no later than the due date, so the last purchase is within that many days (plus a day of rounding). One query
  // for the page tells who has two orders in that span; everyone else is skipped without the full order read.
  const counts = await orderCounts(
    container,
    page.filter((p) => p.customer_id).map((p) => p.customer_id as string),
    now - (REORDER_MAX_INTERVAL_DAYS + 1) * DAY_MS
  )
  for (const pref of page) {
    if (!pref.customer_id) continue
    summary.checked += 1
    const tally = counts.get(pref.customer_id)
    if (!tally || tally.total < 2 || tally.recent < 1) {
      skip("not_due")
      continue
    }
    const email = normaliseEmail(pref.email)
    if (!email) {
      skip("invalid_email")
      continue
    }
    if (await findSuppression(svc, email)) {
      skip("suppressed")
      continue
    }
    const recent = await countRecentEmails(container, {
      to: email,
      templates: [REORDER_REMINDER_TEMPLATE],
      sinceMs: now - REORDER_COOLDOWN_DAYS * DAY_MS,
      cap: 1,
    })
    if (recent >= 1) {
      skip("cooldown")
      continue
    }
    const orders = await orderFacts(container, pref.customer_id)
    const productIds = [...new Set(orders.flatMap((o) => o.lines.map((l) => l.productId)))]
    const products = await productsById(container, productIds)
    const candidate = pickReorderCandidate(orders, now, (id) => products.get(id)?.status === "published")
    if (!candidate || !candidate.variantId) {
      skip("not_due")
      continue
    }
    const units = (await sellableSizes(container, candidate.productId)).get(candidate.variantId)
    if (typeof units !== "number" || units <= 0) {
      skip("out_of_stock")
      continue
    }

    const product = products.get(candidate.productId)!
    const dueDay = new Date(candidate.dueAtMs).toISOString().slice(0, 10)
    const result = await sendMarketingEmail(
      container,
      {
        to: email,
        kind: "reorder_reminder",
        template: REORDER_REMINDER_TEMPLATE,
        idempotencyKey: `${REORDER_REMINDER_TEMPLATE}:${pref.customer_id}:${candidate.productId}:${dueDay}`,
        trigger: "reorder.reminder",
        resource: { type: "product", id: candidate.productId },
        reason: "You are getting this because you asked for Rapid Fire news and offers.",
        customerId: pref.customer_id,
        hasAccount: true,
        source: "reorder",
        render: (footer) =>
          renderTemplate(
            {
              template: REORDER_REMINDER_TEMPLATE,
              data: {
                firstName: null,
                productTitle: product.title,
                lastOrderedOn: laDate(candidate.lastOrderedAtMs),
                productUrl: productUrl(config, product.handle),
                ordersUrl: `${config.storefrontUrl}/us/account/orders`,
                marketing: footer,
              },
            },
            { storefrontUrl: config.storefrontUrl, complianceFooter: config.complianceFooter, supportEmail: config.supportEmail }
          ),
      },
      config
    )
    if (result.status === "sent") {
      summary.sent += 1
    } else {
      skip(result.status === "skipped" ? result.reason : "failed")
    }
  }
  }
  return summary
}
