import { setTimeout as delay } from "node:timers/promises"
import type { Context } from "@medusajs/framework/types"
import type { SqlEntityManager } from "@medusajs/framework/mikro-orm/postgresql"
import type { CashAppAdmissionStore } from "../lib/ledger-types"
import { InjectManager, InjectTransactionManager, MedusaContext, MedusaError, MedusaService } from "@medusajs/framework/utils"
import CashAppPayment from "./models/cashapp-payment"
import CashAppPaymentEvent from "./models/cashapp-payment-event"

class AdmissionLockBusy extends Error {}

class CashAppLedgerModuleService extends MedusaService({
  CashAppPayment,
  CashAppPaymentEvent,
}) {
  @InjectManager()
  async withCashAppAdmissionLock<T>(
    work: (store: CashAppAdmissionStore) => Promise<T>,
    @MedusaContext() context: Context<SqlEntityManager> = {}
  ): Promise<T> {
    const deadline = Date.now() + 30_000
    for (;;) {
      try {
        return await this.withCashAppAdmissionLock_(work, context)
      } catch (error) {
        if (!(error instanceof AdmissionLockBusy)) throw error
        if (context.transactionManager || Date.now() >= deadline) {
          throw new MedusaError(MedusaError.Types.CONFLICT, "Cash App checkout is busy. Please try again.")
        }
        // Retry outside the rolled-back transaction. Blocking lock waiters would
        // occupy the shared pool and starve the holder's native module reads.
        await delay(25)
      }
    }
  }

  @InjectTransactionManager()
  protected async withCashAppAdmissionLock_<T>(
    work: (store: CashAppAdmissionStore) => Promise<T>,
    @MedusaContext() context: Context<SqlEntityManager> = {}
  ): Promise<T> {
    // One short admission transaction across all buyers also serializes key changes
    // and compensation. The durable marker, not this lock, spans native completion.
    const [lock] = await context.transactionManager!.execute(
      "select pg_try_advisory_xact_lock(hashtext(?)) as acquired", ["cashapp:checkout-admission"]
    )
    if (!lock?.acquired) throw new AdmissionLockBusy()
    return await work({
      listCashAppPayments: (filters, config) => this.listCashAppPayments(filters as never, config as never, context) as never,
      updateCashAppPayments: (data) => this.updateCashAppPayments(data as never, context) as never,
    })
  }
}

export default CashAppLedgerModuleService
