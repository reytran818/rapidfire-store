import type { ILockingModule } from "@medusajs/framework/types"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import { COMPLIANCE_MODULE } from "../../modules/compliance"
import type ComplianceModuleService from "../../modules/compliance/service"
import { dayKey } from "../forecasting/engine"
import { daysUntil, statusOf, summarizeDates, type ComplianceKind, type ComplianceRow } from "./dates"

export const MAX_DATES = 500

export const complianceService = (scope: { resolve<T = unknown>(key: string): T }) => scope.resolve<ComplianceModuleService>(COMPLIANCE_MODULE)

/** Shared lock covers admission and writes, including reopening a completed date. */
export function withDateWrite<T>(scope: { resolve<T = unknown>(key: string): T }, work: () => Promise<T>): Promise<T> {
  return scope.resolve<ILockingModule>(Modules.LOCKING).execute("compliance-date-capacity", work, { timeout: 15 })
}

export async function assertDateCapacity(service: ComplianceModuleService): Promise<void> {
  const existing = await service.listComplianceDates({ done: false }, { take: 1, skip: MAX_DATES - 1, select: ["id"] })
  if (existing.length > 0) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Too many unfinished deadlines. Mark an unfinished deadline done before adding or reopening another.")
}

type Stored = { id: string; kind: string; title: string; due_date: string; notes: string | null; done: boolean; done_at?: Date | string | null }

export const toRow = (r: Stored): ComplianceRow => ({
  id: r.id,
  kind: r.kind as ComplianceKind,
  title: r.title,
  due_date: r.due_date,
  notes: r.notes ?? null,
  done: !!r.done,
})

/** All active dates plus the latest 500 completed dates. History cannot crowd active dates out of the staff view. */
export async function listDates(scope: { resolve<T = unknown>(key: string): T }, now: number = Date.now()) {
  const today = dayKey(now)
  const service = complianceService(scope)
  const [active, done] = await Promise.all([
    service.listComplianceDates({ done: false }, { take: MAX_DATES, order: { due_date: "ASC" } }),
    service.listComplianceDates({ done: true }, { take: MAX_DATES, order: { done_at: "DESC", created_at: "DESC" } }),
  ])
  const summary = summarizeDates(([...active, ...done] as Stored[]).map(toRow), today)
  return {
    today,
    counts: summary.counts,
    dates: summary.rows.map((r) => ({ ...r, status: statusOf(r, today), days_until: daysUntil(r.due_date, today) })),
  }
}
