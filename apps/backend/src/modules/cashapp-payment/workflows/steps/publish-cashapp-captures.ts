import type { IEventBusModuleService, IPaymentModuleService } from "@medusajs/framework/types"
import { Modules, PaymentEvents } from "@medusajs/framework/utils"
import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk"
import type { LoadedCashApp } from "../../lib/load"
import { resolveLedger } from "../../lib/load"

/** Final, irreversible publication after native bookkeeping and the staff audit succeed. */
export const publishCashAppCapturesStep = createStep(
  "publish-cash-app-captures",
  async ({ loaded }: { loaded: LoadedCashApp; audit: { recorded: boolean } }, { container, eventGroupId }) => {
    const ledger = resolveLedger(container)
    const [record] = await ledger.listCashAppPayments({ payment_id: loaded.payment.id }, { take: 1 })
    if (!record) throw new Error("Cash App audit record is missing")
    const payment = await container.resolve<IPaymentModuleService>(Modules.PAYMENT)
      .retrievePayment(loaded.payment.id, { relations: ["captures"] })
    const eventBus = container.resolve<IEventBusModuleService>(Modules.EVENT_BUS)
    // Replace the native workflow's unkeyed, compensatable event with one keyed by capture.
    if (eventGroupId) {
      await eventBus.clearGroupedEvents(eventGroupId, { eventNames: [PaymentEvents.CAPTURED] })
    }
    const published = await ledger.listCashAppPaymentEvents({ cashapp_payment_id: record.id, action: "capture_published" })
    for (const capture of payment.captures ?? []) {
      if (published.some((event) => event.details?.capture_id === capture.id)) continue
      const key = `cashapp-captured-${capture.id}`
      await eventBus.emit({
        name: PaymentEvents.CAPTURED,
        data: { id: payment.id },
        metadata: { eventGroupId: key },
        // Retain the Redis job: an acknowledged release followed by a failed ledger write
        // must not enqueue a second delivery, even after the first job has completed.
        options: { jobId: key, removeOnComplete: false, removeOnFail: false, attempts: 10 },
      })
      await eventBus.releaseGroupedEvents(key)
      await ledger.createCashAppPaymentEvents({
        cashapp_payment_id: record.id,
        action: "capture_published",
        actor_type: "system",
        actor_id: null,
        details: { payment_id: payment.id, capture_id: capture.id },
      })
    }
    // No compensation: the capture and its publication cannot be undone.
    return new StepResponse({ published: true })
  }
)
