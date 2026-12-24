import { InjectTransactionManager, MedusaContext, MedusaService } from "@medusajs/framework/utils"
import type { Context } from "@medusajs/framework/types"
import type { SqlEntityManager } from "@medusajs/framework/mikro-orm/postgresql"
import { readAnalytics } from "../../lib/visitor-tracking/analytics/read"
import type { AnalyticsQuery } from "../../lib/visitor-tracking/analytics/range"
import IpInfo from "./models/ip-info"
import IpLookupHealth from "./models/ip-lookup-health"
import IpLookupUsage from "./models/ip-lookup-usage"
import Visitor from "./models/visitor"
import VisitorDailyStat from "./models/visitor-daily-stat"
import VisitorEvent from "./models/visitor-event"

// Storage only. Ingestion, linking, statistics and retention live in
// src/lib/visitor-tracking (pure rules, unit tested) and write through the
// shared database connection with ON CONFLICT upserts.
class VisitorTrackingModuleService extends MedusaService({
  Visitor,
  VisitorEvent,
  VisitorDailyStat,
  IpInfo,
  IpLookupUsage,
  IpLookupHealth,
}) {
  @InjectTransactionManager()
  async analyticsReport(input: AnalyticsQuery, @MedusaContext() context: Context<SqlEntityManager> = {}) {
    const manager = context.transactionManager as SqlEntityManager
    await manager.execute("set local statement_timeout = '15000ms'")
    await manager.execute("set local work_mem = '32MB'")
    return readAnalytics({ raw: (sql, bindings = []) => manager.execute(sql, [...bindings]) }, input)
  }
}

export default VisitorTrackingModuleService
