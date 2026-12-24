import type { Context } from "@medusajs/framework/types"
import type { SqlEntityManager } from "@medusajs/framework/mikro-orm/postgresql"
import { InjectManager, InjectTransactionManager, MedusaContext, MedusaService } from "@medusajs/framework/utils"
import ShippingAccount from "./models/shipping-account"
import ShippingAssignment from "./models/shipping-assignment"
import ShippingReassignment from "./models/shipping-reassignment"

/** One feature-wide Postgres advisory lock: every assignment, reassignment and account change is serialised on it. */
export const SHIPPING_ACCOUNTS_LOCK_KEY = "shipping_accounts:feature"

class ShippingAccountModuleService extends MedusaService({ ShippingAccount, ShippingAssignment, ShippingReassignment }) {
  /**
   * Runs `job` in ONE database transaction that first takes the feature-wide advisory lock (released at commit or
   * rollback, so it works across processes and survives a crash). The job gets the shared context: pass it to every
   * read and write so the eligibility check sees the state the write is made on, and a failure rolls everything back.
   */
  @InjectManager()
  async withFeatureLock<T>(job: (sharedContext: Context) => Promise<T>, @MedusaContext() sharedContext: Context<SqlEntityManager> = {}): Promise<T> {
    return await this.withFeatureLock_(job, sharedContext)
  }

  @InjectTransactionManager()
  protected async withFeatureLock_<T>(job: (sharedContext: Context) => Promise<T>, @MedusaContext() sharedContext: Context<SqlEntityManager> = {}): Promise<T> {
    const manager = sharedContext.transactionManager as SqlEntityManager
    await manager.execute("select pg_advisory_xact_lock(hashtext(?))", [SHIPPING_ACCOUNTS_LOCK_KEY])
    return await job(sharedContext as Context)
  }
}

export default ShippingAccountModuleService
