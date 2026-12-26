import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { cartIsLocked } from "../../modules/crypto-payment/lib/cart-lock"
import {
  ABANDONED_CART_1_TEMPLATE,
  ABANDONED_CART_2_TEMPLATE,
  renderTemplate,
} from "../../modules/email/templates"
import type { LineItemView } from "../../modules/email/templates"
import { type EmailRuntimeConfig, loadEmailRuntimeConfig } from "../email/config"
import { cartRecoveryUrl } from "../email/links"
import { normaliseEmail } from "../email/marketing-rules"
import { sendMarketingEmail } from "../email/marketing"
import { formatMoney, toNumber } from "../email/money"
import { singleLine } from "../email/order-view"
import { checkEligibility, lifecycleService } from "../email/preferences"
import { hasValidAgeVerification } from "../age-verification"
import { digest, type ResolverContainer } from "../email/send"
import { countRecentEmailsForOtherResources, HOUR_MS } from "../email/throttle"
import { cartToken, resolveTokenSecret } from "../email/tokens"
import { wentToMainStore } from "../octopay/hand-over"
import {
  anyItemUnavailable,
  CLOSED_RECOVERY_REASONS,
  type CartCandidate,
  type CartState,
  decideRecovery,
  decideReminder,
  LATE_WINDOW_HOURS,
  MAX_SEND_FAILURES,
  TERMINAL_STOP_REASONS,
  type VariantStock,
} from "./abandoned-cart"

import { runExclusive } from "./lock"

type Logger = { info(m: string): void; warn(m: string): void; error(m: string): void }
type Query = { graph: (args: Record<string, unknown>) => Promise<{ data: Array<Record<string, any>> }> }

/** One person gets at most one abandoned-cart reminder per day, however many carts they left. */
export const RECIPIENT_COOLDOWN_MS = 24 * HOUR_MS
/** Orders newer than this are checked when deciding whether a cart's owner already ordered. */
export const LOOKBACK_DAYS = 14
const PAGE = 200
/** At most this many pages of candidate carts per run (1,000 carts). */
const MAX_PAGES = 5

export type RunSummary = {
  enabled: boolean
  considered: number
  sent: number
  failed: number
  skipped: Record<string, number>
  recovered: number
  dry_run: boolean
}

function loggerOf(container: ResolverContainer): Logger {
  try {
    return container.resolve(ContainerRegistrationKeys.LOGGER) as Logger
  } catch {
    return console
  }
}

const CART_FIELDS = [
  "id",
  "email",
  "customer_id",
  "currency_code",
  "created_at",
  "updated_at",
  "completed_at",
  "item_subtotal",
  "total",
  "customer.first_name",
  "customer.has_account",
  "metadata",
  "shipping_address.first_name",
  "items.variant_id",
  "items.title",
  "items.product_title",
  "items.variant_title",
  "items.quantity",
  "items.unit_price",
  "items.total",
  "payment_collection.payment_sessions.provider_id",
  "payment_collection.payment_sessions.status",
  "payment_collection.payment_sessions.data",
]

function cents(value: unknown): number {
  return Math.round(toNumber(value) * 100)
}

export function itemViews(items: Array<Record<string, any>>, currency: string): LineItemView[] {
  return items
    .filter((i) => i && Number(i.quantity) > 0)
    .map((i) => {
      const variant = singleLine(i.variant_title, 120)
      return {
        title: singleLine(i.product_title, 160) ?? singleLine(i.title, 160) ?? "Item",
        variant: variant && variant.toLowerCase() !== "default" ? variant : null,
        quantity: toNumber(i.quantity),
        unitPrice: formatMoney(i.unit_price, currency),
        total: formatMoney(i.total, currency),
      }
    })
}

async function loadStock(query: Query, variantIds: string[]): Promise<Map<string, VariantStock>> {
  const out = new Map<string, VariantStock>()
  if (!variantIds.length) {
    return out
  }
  const { data } = await query.graph({
    entity: "variant",
    fields: [
      "id",
      "manage_inventory",
      "allow_backorder",
      "product.status",
      "inventory_items.required_quantity",
      "inventory_items.inventory.location_levels.stocked_quantity",
      "inventory_items.inventory.location_levels.reserved_quantity",
    ],
    filters: { id: variantIds },
  })
  for (const v of data) {
    let available: number | null = null
    if (v.manage_inventory) {
      // The smallest number of whole kits the stock covers (a variant can need several inventory items).
      const kits = (v.inventory_items ?? []).map((link: any) => {
        const levels = link?.inventory?.location_levels ?? []
        const free = levels.reduce(
          (sum: number, l: any) => sum + (toNumber(l.stocked_quantity) - toNumber(l.reserved_quantity)),
          0
        )
        return Math.floor(free / Math.max(1, toNumber(link?.required_quantity) || 1))
      })
      available = kits.length ? Math.min(...kits) : 0
    }
    out.set(v.id, {
      manage_inventory: v.manage_inventory,
      allow_backorder: v.allow_backorder,
      available,
      published: v.product?.status === "published",
    })
  }
  return out
}

/**
 * Writes the per-cart state row. Two processes (production runs two) can reach the same cart together: a unique
 * violation on create falls back to updating the row the other process just made.
 */
async function saveState(
  svc: ReturnType<typeof lifecycleService>,
  existing: { id?: string } | null,
  cartId: string,
  patch: Record<string, unknown>
): Promise<void> {
  if (existing?.id) {
    await svc.updateAbandonedCarts({ id: existing.id, ...patch } as never)
    return
  }
  try {
    await svc.createAbandonedCarts({ cart_id: cartId, ...patch } as never)
  } catch (error) {
    if (!/unique|duplicate|already exists/i.test((error as Error)?.message ?? "")) {
      throw error
    }
    const [row] = await svc.listAbandonedCarts({ cart_id: cartId }, { take: 1 })
    if (row) {
      await svc.updateAbandonedCarts({ id: (row as any).id, ...patch } as never)
    }
  }
}

const RECOVERY_PAGE = 500
const RECOVERY_MAX_PAGES = 4
const RECOVERY_BUDGET_MS = 5_000
// Renewed by the Redis provider; allows slow full pages and bounds crash recovery to 15 minutes.
const RECOVERY_LOCK_EXPIRE_SECONDS = 15 * 60

/**
 * Bounded, resumable sweep under a shared lock covering both job and admin callers. Reminder age never expires eligibility.
 * Checkpoint only completed pages: a crash retries the unfinished page, whose recovery writes are idempotent.
 * Both open and recovered rows share one cursor, so changing status cannot skip a row or starve corrections.
 * The time budget yields between pages; an in-flight page can finish after the budget.
 */
export async function reconcileRecoveries(container: ResolverContainer, now: number = Date.now()): Promise<number> {
  let recovered = 0
  await runExclusive(container, "email-lifecycle:recovery-scan", async (signal) => {
    const svc = lifecycleService(container)
    await svc.saveSettings({})
    signal?.throwIfAborted()
    // Clear only on success: a thrown scan or a process exit leaves an honest incomplete/failed state.
    await svc.updateLifecycleSettings({ key: "default", recovery_reconcile_failed: true })
    recovered = await reconcileRecoverySweep(container, now, signal)
    signal?.throwIfAborted()
    await svc.updateLifecycleSettings({ key: "default", recovery_reconcile_failed: false, recovery_checked_at: new Date(now) })
  }, { expire: RECOVERY_LOCK_EXPIRE_SECONDS })
  return recovered
}

async function reconcileRecoverySweep(container: ResolverContainer, now: number, signal?: AbortSignal): Promise<number> {
  signal?.throwIfAborted()
  const started = Date.now()
  const svc = lifecycleService(container)
  let [settings] = await svc.listLifecycleSettings({ key: "default" }, { take: 1 })
  let cursor = settings?.recovery_scan_cursor ?? null
  let upper = settings?.recovery_scan_upper_id ?? null
  let storedUpper = upper
  const filters = { status: ["active", "stopped", "recovered"], reminders_sent: { $gt: 0 } }
  if (!upper) {
    // Freeze the sweep's end so a growing tail cannot prevent revisiting earlier orders.
    const [last] = await svc.listAbandonedCarts(filters as never, { take: 1, order: { id: "DESC" }, select: ["id"] } as never)
    if (!last) {
      return 0
    }
    upper = last.id
  }
  const checkpoint = async (next: string | null, nextUpper: string | null) => {
    signal?.throwIfAborted()
    if (next === cursor && nextUpper === storedUpper) {
      return
    }
    if (!settings) {
      // Initialize the ordinary singleton. Keep scan state on that row: reports expect only one settings row.
      await svc.saveSettings({})
      const initialized = await svc.listLifecycleSettings({ key: "default" }, { take: 1 })
      settings = initialized[0]
    }
    signal?.throwIfAborted()
    // Update only the cursor, so a staff settings save cannot be overwritten by an old settings snapshot.
    await svc.updateLifecycleSettings({ key: "default", recovery_scan_cursor: next, recovery_scan_upper_id: nextUpper })
    cursor = next
    storedUpper = nextUpper
  }
  let total = 0
  for (let page = 0; page < RECOVERY_MAX_PAGES; page++) {
    signal?.throwIfAborted()
    const rows = (await svc.listAbandonedCarts({
      ...filters,
      id: { ...(cursor ? { $gt: cursor } : {}), $lte: upper },
    } as never, { take: RECOVERY_PAGE, order: { id: "ASC" } } as never)) as any[]
    const eligible = rows.filter((r) => !CLOSED_RECOVERY_REASONS.has(r.stop_reason ?? ""))
    total += await reconcileChunk(container, eligible, now, signal)
    // End of the sweep wraps on the NEXT run, never restarting within the same budget.
    const end = rows.length < RECOVERY_PAGE || rows[rows.length - 1].id === upper
    await checkpoint(end ? null : rows[rows.length - 1].id, end ? null : upper)
    if (end || Date.now() - started >= RECOVERY_BUDGET_MS) {
      break
    }
  }
  return total
}

async function reconcileChunk(container: ResolverContainer, withReminders: any[], now: number, signal?: AbortSignal): Promise<number> {
  signal?.throwIfAborted()
  const svc = lifecycleService(container)
  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query
  if (!withReminders.length) {
    return 0
  }
  // The reminder link opens a NEW cart (restored_cart_id); either cart being completed counts as recovery.
  const cartIds = [...new Set(withReminders.flatMap((r) => [r.cart_id, r.restored_cart_id].filter(Boolean) as string[]))]
  const { data: carts } = await query.graph({
    entity: "cart",
    fields: ["id", "completed_at"],
    filters: { id: cartIds },
    pagination: { take: cartIds.length },
  })
  const completed = new Map<string, string>()
  for (const c of carts) {
    if (c.completed_at) {
      completed.set(c.id, c.completed_at)
    }
  }
  if (!completed.size) {
    return 0
  }
  signal?.throwIfAborted()
  const { data: links } = await query.graph({
    entity: "order_cart",
    fields: ["order_id", "cart_id"],
    filters: { cart_id: [...completed.keys()] },
    pagination: { take: completed.size * 2 },
  })
  const orderOf = new Map<string, string>(links.map((l) => [l.cart_id, l.order_id]))
  const orderIds = [...orderOf.values()]
  if (!orderIds.length) {
    return 0
  }
  signal?.throwIfAborted()
  const { data: orders } = await query.graph({
    entity: "order",
    fields: ["id", "status", "created_at", "item_subtotal", "payment_collections.status"],
    filters: { id: orderIds },
    pagination: { take: orderIds.length },
  })
  const byId = new Map<string, Record<string, any>>(orders.map((o) => [o.id, o]))

  let recovered = 0
  for (const row of withReminders) {
    signal?.throwIfAborted()
    const doneCart = [row.restored_cart_id, row.cart_id].find((id) => id && completed.has(id)) as string | undefined
    const orderId = doneCart ? orderOf.get(doneCart) : undefined
    const order = orderId ? byId.get(orderId) : undefined
    if (!doneCart || !orderId || !order) {
      continue
    }
    const decision = decideRecovery(
      {
        status: order.status,
        created_at: order.created_at,
        paid: ((order.payment_collections ?? []) as Array<{ status?: string }>).some((c) => c?.status === "completed"),
      },
      now
    )
    if (decision === "recovered" && row.status !== "recovered") {
      await svc.updateAbandonedCarts({
        id: row.id,
        status: "recovered",
        stop_reason: null,
        recovered_at: new Date(completed.get(doneCart)!),
        recovered_order_id: orderId,
        recovered_value_cents: cents(order.item_subtotal),
      })
      recovered++
    } else if (decision === "recovered" && row.status === "recovered" && row.recovered_value_cents !== cents(order.item_subtotal)) {
      // Counted under the earlier rule (order total): restate it as the item subtotal.
      await svc.updateAbandonedCarts({ id: row.id, recovered_value_cents: cents(order.item_subtotal), recovered_order_id: orderId })
    } else if (decision === "waiting" && row.status === "recovered") {
      // Counted as recovered before payment was required: take it back out until the order is paid.
      await svc.updateAbandonedCarts({
        id: row.id,
        status: "active",
        stop_reason: null,
        recovered_at: null,
        recovered_order_id: null,
        recovered_value_cents: null,
      })
    } else if (decision === "canceled" || decision === "expired") {
      // Not a recovery (any more): close the row so it is never revisited, and take back an earlier recovered count.
      await svc.updateAbandonedCarts({
        id: row.id,
        status: "stopped",
        stop_reason: decision === "canceled" ? "order_canceled" : "order_unpaid",
        recovered_at: null,
        recovered_order_id: null,
        recovered_value_cents: null,
      })
    }
  }
  return recovered
}

/** True when the cart's metadata holds a genuine signed 21+ record for this cart. */
function ageVerified(raw: Record<string, any>): boolean {
  try {
    return hasValidAgeVerification(raw.metadata, raw.id)
  } catch {
    // No signing secret configured: nothing can be verified, so nothing is mailed.
    return false
  }
}

/**
 * Persists why a cart is not being reminded (shown in the admin list). Terminal reasons close the row; the others
 * only annotate a cart that was already reminded (no row is created for a cart that never got one, so a store with
 * few opted-in shoppers does not fill the table). Writes only when the value changed.
 */
async function noteReason(
  svc: ReturnType<typeof lifecycleService>,
  state: any,
  cartId: string,
  reason: string,
  base: Record<string, unknown>
): Promise<void> {
  const terminal = TERMINAL_STOP_REASONS.has(reason)
  if (!state?.id) {
    // Nothing was ever sent: only remember a terminal reason (ordered some other way), so it is not looked at again.
    if (terminal && reason === "ordered") {
      await saveState(svc, null, cartId, { ...base, status: "stopped", stop_reason: reason })
    }
    return
  }
  if (state.status === "recovered" || (state.stop_reason === reason && (!terminal || state.status === "stopped"))) {
    return
  }
  await saveState(svc, state, cartId, terminal ? { status: "stopped", stop_reason: reason } : { stop_reason: reason })
}

/**
 * The abandoned-cart pass: reconcile recoveries, then send due reminders. Safe to run twice (the idempotency
 * key per cart and step). Does nothing unless staff switched the feature on, and never touches carts that were
 * last updated before it was switched on.
 */
export async function runAbandonedCartReminders(
  container: ResolverContainer,
  options: { now?: number; limit?: number; dryRun?: boolean; config?: EmailRuntimeConfig } = {}
): Promise<RunSummary> {
  const now = options.now ?? Date.now()
  const limit = options.limit ?? 50
  const config = options.config ?? loadEmailRuntimeConfig()
  const logger = loggerOf(container)
  const svc = lifecycleService(container)
  const summary: RunSummary = {
    enabled: false,
    considered: 0,
    sent: 0,
    failed: 0,
    skipped: {},
    recovered: 0,
    dry_run: options.dryRun ?? false,
  }
  const bump = (reason: string) => {
    summary.skipped[reason] = (summary.skipped[reason] ?? 0) + 1
  }

  try {
    summary.recovered = await reconcileRecoveries(container, now)
  } catch (error) {
    logger.warn(`[abandoned-carts] could not reconcile recoveries: ${(error as Error).message}`)
  }

  const settings = await svc.getSettings()
  summary.enabled = settings.abandoned_enabled
  if (!settings.abandoned_enabled) {
    return summary
  }

  const query = container.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query
  const enabledAt = settings.abandoned_enabled_at ? new Date(settings.abandoned_enabled_at).getTime() : 0
  // Only carts that can still be due: idle for at least the first delay, and not so long that even the second
  // reminder would be late (carts older than that are never mailed, so they must not crowd out the others).
  const since = Math.max(now - (settings.abandoned_second_delay_hours + LATE_WINDOW_HOURS) * HOUR_MS, enabledAt)
  const idleBefore = now - settings.abandoned_first_delay_hours * HOUR_MS

  const carts: Array<Record<string, any>> = []
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data } = await query.graph({
      entity: "cart",
      fields: CART_FIELDS,
      filters: {
        completed_at: null,
        email: { $ne: null },
        updated_at: { $gte: new Date(since), $lte: new Date(idleBefore) },
      },
      pagination: { take: PAGE, skip: page * PAGE, order: { updated_at: "DESC" } },
    })
    carts.push(...data)
    if (data.length < PAGE) {
      break
    }
  }
  summary.considered = carts.length
  if (!carts.length) {
    return summary
  }

  const rows = await svc.listAbandonedCarts({ cart_id: carts.map((c) => c.id) }, { take: carts.length })
  const stateOf = new Map<string, any>(rows.map((r: any) => [r.cart_id, r]))

  const emails = [...new Set(carts.map((c) => normaliseEmail(c.email ?? "")).filter((e): e is string => Boolean(e)))]
  const lastOrder = new Map<string, string>()
  if (emails.length) {
    const { data: orders } = await query.graph({
      entity: "order",
      fields: ["email", "created_at"],
      filters: { email: emails, created_at: { $gte: new Date(now - LOOKBACK_DAYS * 24 * HOUR_MS) } },
    })
    for (const o of orders) {
      const key = normaliseEmail(o.email ?? "")
      if (key && (!lastOrder.has(key) || new Date(o.created_at) > new Date(lastOrder.get(key)!))) {
        lastOrder.set(key, o.created_at)
      }
    }
  }

  const variantIds = [...new Set(carts.flatMap((c) => (c.items ?? []).map((i: any) => i.variant_id).filter(Boolean)))]
  const stock = await loadStock(query, variantIds as string[])

  for (const raw of carts) {
    if (summary.sent >= limit) {
      break
    }
    const email = normaliseEmail(raw.email ?? "")
    const candidate: CartCandidate = {
      id: raw.id,
      email,
      customer_id: raw.customer_id ?? null,
      currency_code: raw.currency_code,
      created_at: raw.created_at,
      updated_at: raw.updated_at,
      completed_at: raw.completed_at,
      items: raw.items ?? [],
      locked: cartIsLocked(
        { completed_at: raw.completed_at, payment_collection: raw.payment_collection },
        now
      ),
      ageVerified: ageVerified(raw),
    }
    const state = (stateOf.get(raw.id) as CartState) ?? null
    const decision = decideReminder({
      cart: candidate,
      state,
      settings: {
        enabled: true,
        enabledAt: settings.abandoned_enabled_at,
        firstDelayHours: settings.abandoned_first_delay_hours,
        secondDelayHours: settings.abandoned_second_delay_hours,
      },
      now,
      latestOrderAt: email ? (lastOrder.get(email) ?? null) : null,
      unavailable: anyItemUnavailable(candidate.items, stock),
    })
    if (decision.action !== "send") {
      bump(`${decision.action}:${decision.reason}`)
      if (!options.dryRun && (decision.action === "stop" || ["unavailable", "crypto_locked", "no_age_record"].includes(decision.reason))) {
        const base = { email, customer_id: raw.customer_id ?? null, currency_code: raw.currency_code ?? null }
        await noteReason(svc, state, raw.id, decision.reason, base)
      }
      continue
    }
    if (!email) {
      continue
    }
    // Paid at the main store, or on its way there when it was last heard of: that order is no order here, so nothing above knows of it.
    if (await wentToMainStore(container, raw.id)) {
      bump("skip:main_store")
      continue
    }

    // At most one reminder per recipient per day across their DIFFERENT carts (a cart's own two reminders are
    // spaced by the delays above).
    const recent = await countRecentEmailsForOtherResources(container, {
      to: email,
      templates: [ABANDONED_CART_1_TEMPLATE, ABANDONED_CART_2_TEMPLATE],
      sinceMs: now - RECIPIENT_COOLDOWN_MS,
      resourceId: raw.id,
    })
    if (recent >= 1) {
      bump("skip:recipient_cap")
      continue
    }
    if (options.dryRun) {
      const eligible = await checkEligibility(container, email, "reminder", {
        requireOptInForReminders: settings.abandoned_require_opt_in,
      })
      if (!eligible.ok) {
        bump(`skipped:${eligible.reason}`)
        continue
      }
      summary.sent++
      logger.info(`[abandoned-carts] dry run: would send step ${decision.step} for cart ${raw.id}`)
      continue
    }

    const template = decision.step === 1 ? ABANDONED_CART_1_TEMPLATE : ABANDONED_CART_2_TEMPLATE
    const currency = raw.currency_code ?? "usd"
    const items = itemViews(raw.items ?? [], currency)
    // Guests get a neutral greeting: the shipping first name is typed by the buyer and may not be the mailbox owner's.
    const firstName = raw.customer?.has_account === true ? singleLine(raw.customer?.first_name, 60) : null
    const restoreUrl = cartRecoveryUrl(config, cartToken(raw.id, resolveTokenSecret(), now))
    const result = await sendMarketingEmail(
      container,
      {
        to: email,
        kind: "reminder",
        template,
        idempotencyKey: `${template}:${raw.id}`,
        trigger: "abandoned-cart",
        resource: { type: "cart", id: raw.id },
        reason: "You are receiving this because you started a checkout on Rapid Fire with this email address.",
        customerId: raw.customer_id ?? null,
        hasAccount: raw.customer?.has_account === true,
        requireOptInForReminders: settings.abandoned_require_opt_in,
        source: "checkout",
        render: (footer) =>
          renderTemplate(
            {
              template,
              data: {
                step: decision.step,
                firstName,
                items,
                subtotal: formatMoney(raw.item_subtotal ?? raw.total, currency),
                restoreUrl,
                marketing: footer,
              },
            },
            { storefrontUrl: config.storefrontUrl, complianceFooter: config.complianceFooter, supportEmail: config.supportEmail }
          ),
      },
      config
    )

    // A "duplicate" means the email already went out and only our state row is missing: record it.
    if (result.status === "sent" || (result.status === "skipped" && result.reason === "duplicate")) {
      if (result.status === "sent") {
        summary.sent++
      }
      const patch = {
        email,
        customer_id: raw.customer_id ?? null,
        currency_code: currency,
        item_count: items.reduce((n, i) => n + i.quantity, 0),
        value_cents: cents(raw.total),
        reminders_sent: decision.step,
        last_reminder_at: new Date(now),
        ...(decision.step === 1 ? { first_reminder_at: new Date(now) } : {}),
      }
      await saveState(svc, state as any, raw.id, {
        ...patch,
        // The second reminder is the last: the row closes (a completed cart is still counted as recovered).
        status: decision.step === 2 ? "stopped" : "active",
        stop_reason: decision.step === 2 ? "max_reminders" : null,
      })
      logger.info(`[abandoned-carts] step ${decision.step} reminder sent for cart ${raw.id} to ${digest(email, 10)}`)
    } else if (result.status === "failed") {
      summary.failed++
      const failures = ((state as any)?.send_failures ?? 0) + 1
      await saveState(
        svc,
        state as any,
        raw.id,
        state
          ? { send_failures: failures, ...(failures >= MAX_SEND_FAILURES ? { status: "stopped", stop_reason: "send_failed" } : {}) }
          : { email, customer_id: raw.customer_id ?? null, currency_code: currency, send_failures: 1, status: "active" }
      )
    } else {
      bump(`${result.status}:${result.reason}`)
      if (["suppressed", "reminders_off", "no_marketing_consent"].includes(result.reason)) {
        await noteReason(svc, state, raw.id, result.reason, {})
      }
    }
  }
  return summary
}
