import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import type { IPaymentModuleService, MedusaContainer } from "@medusajs/framework/types"
import { loadCashAppConfig } from "../../modules/cashapp-payment/lib/config"
import { autoCancelHoursFor } from "../../modules/cashapp-payment/lib/hours"
import { loadCashAppByPayment } from "../../modules/cashapp-payment/lib/load"
import { CASHAPP_PROVIDER_ID } from "../../modules/cashapp-payment/lib/session"
import { CASHAPP_REMINDER_TEMPLATE, renderTemplate } from "../../modules/email/templates"
import { type EmailRuntimeConfig, loadEmailRuntimeConfig } from "../email/config"
import { formatDate } from "../email/money"
import { loadOrder } from "../email/order-emails"
import { buildOrderView, isLegacyOrder } from "../email/order-view"
import { type ResolverContainer, sendEmail } from "../email/send"
import { overHourlyLimit } from "../email/throttle"
import { lifecycleService } from "../email/preferences"

// One reminder, ahead of the Cash App auto-cancel (default: 48 h after the order, reminder 24 h before the
// cancel). Transactional: it is about the customer's own order and the payment they were asked to make.

export type CashAppReminderDecision =
  | { action: "send"; cancelsAt: Date }
  | { action: "wait"; remindAt: Date }
  | { action: "skip"; reason: "paid" | "payment_canceled" | "order_canceled" | "reported" | "fulfilled" | "past_due" }

const HOUR_MS = 3_600_000

export function decideCashAppReminder(input: {
  placedAt: Date
  now: Date
  windowHours: number
  hoursBefore: number
  captured: boolean
  paymentCanceled: boolean
  orderStatus?: string | null
  /** The customer reported paying: staff are matching it, a "please pay" reminder would be wrong. */
  reported: boolean
  activeFulfillments: number
}): CashAppReminderDecision {
  if (input.captured) {
    return { action: "skip", reason: "paid" }
  }
  if (input.paymentCanceled) {
    return { action: "skip", reason: "payment_canceled" }
  }
  if (input.orderStatus === "canceled") {
    return { action: "skip", reason: "order_canceled" }
  }
  if (input.reported) {
    return { action: "skip", reason: "reported" }
  }
  if (input.activeFulfillments > 0) {
    return { action: "skip", reason: "fulfilled" }
  }
  const cancelsAt = new Date(input.placedAt.getTime() + input.windowHours * HOUR_MS)
  if (input.now.getTime() >= cancelsAt.getTime()) {
    return { action: "skip", reason: "past_due" }
  }
  // A short window (a test setting) reminds at the halfway point instead of before the order existed.
  const lead = Math.min(input.hoursBefore, input.windowHours / 2)
  const remindAt = new Date(cancelsAt.getTime() - lead * HOUR_MS)
  return input.now.getTime() >= remindAt.getTime() ? { action: "send", cancelsAt } : { action: "wait", remindAt }
}

export type CashAppReminderSummary = { checked: number; sent: number; skipped: Record<string, number> }

export async function runCashAppReminders(
  container: MedusaContainer,
  options: { now?: Date; config?: EmailRuntimeConfig; limit?: number } = {}
): Promise<CashAppReminderSummary> {
  const now = options.now ?? new Date()
  const config = options.config ?? loadEmailRuntimeConfig()
  const summary: CashAppReminderSummary = { checked: 0, sent: 0, skipped: {} }
  const bump = (r: string) => {
    summary.skipped[r] = (summary.skipped[r] ?? 0) + 1
  }
  const settings = await lifecycleService(container).getSettings()
  if (!settings.cashapp_reminder_enabled) {
    return summary
  }
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const cashApp = loadCashAppConfig(process.env)
  const payments = container.resolve(Modules.PAYMENT) as IPaymentModuleService
  const open = await payments.listPayments(
    { provider_id: CASHAPP_PROVIDER_ID, captured_at: null, canceled_at: null } as never,
    { select: ["id"], take: 500, order: { created_at: "ASC" } }
  )

  for (const { id } of open) {
    if (summary.sent >= (options.limit ?? 50)) {
      break
    }
    summary.checked++
    try {
      const loaded = await loadCashAppByPayment(container, id)
      if (!loaded.order) {
        continue
      }
      const reported = Boolean(loaded.record?.customer_reported_at)
      const decision = decideCashAppReminder({
        placedAt: new Date(loaded.order.created_at),
        now,
        windowHours: autoCancelHoursFor(cashApp, loaded.order.created_at),
        hoursBefore: settings.cashapp_reminder_hours_before,
        captured: Boolean(loaded.payment.captured_at) || loaded.payment.capture_count > 0,
        paymentCanceled: Boolean(loaded.payment.canceled_at),
        orderStatus: loaded.order.status,
        reported,
        activeFulfillments: loaded.order.active_fulfillments,
      })
      if (decision.action === "wait") {
        continue
      }
      if (decision.action === "skip") {
        bump(decision.reason)
        continue
      }
      const order = await loadOrder(container as ResolverContainer, loaded.order.id)
      if (!order || isLegacyOrder(order) || !order.email) {
        bump("no_recipient")
        continue
      }
      // Placing an unpaid Cash App order is free, so cap how many reminders one address can get per hour.
      const limited = await overHourlyLimit(container as ResolverContainer, {
        to: order.email,
        templates: [CASHAPP_REMINDER_TEMPLATE],
        limit: 5,
        now: now.getTime(),
      })
      if (limited.over) {
        bump("throttled")
        continue
      }
      const view = buildOrderView(order, config)
      const cancelsAt = formatDate(decision.cancelsAt) ?? decision.cancelsAt.toISOString()
      // One cancel time in the whole email: the one this job computed from the order, not the session's own field.
      if (view.payment.instructions?.kind === "cashapp") {
        view.payment.instructions.expiresAt = cancelsAt
      }
      const result = await sendEmail(
        container as ResolverContainer,
        {
          to: order.email,
          template: CASHAPP_REMINDER_TEMPLATE,
          rendered: renderTemplate(
            {
              template: CASHAPP_REMINDER_TEMPLATE,
              data: { order: view, cancelsAt },
            },
            { storefrontUrl: config.storefrontUrl, complianceFooter: config.complianceFooter, supportEmail: config.supportEmail }
          ),
          idempotencyKey: `${CASHAPP_REMINDER_TEMPLATE}:${id}`,
          trigger: "cashapp-reminder",
          resource: { type: "order", id: order.id },
        },
        config
      )
      if (result.status === "sent") {
        summary.sent++
        logger.info(`[cashapp-reminder] reminder sent for order ${order.id}`)
      } else {
        bump(`${result.status}:${"reason" in result ? result.reason : ""}`)
      }
    } catch (error) {
      logger.error(`[cashapp-reminder] payment ${id}: ${(error as Error).message}`)
    }
  }
  return summary
}
