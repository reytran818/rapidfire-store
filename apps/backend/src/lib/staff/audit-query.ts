import { intParam, strParam } from "./http"

export type AuditFilters = Record<string, unknown>

/** Query string -> module filters for the activity log. Every value is bounded and treated as data. */
export function auditFiltersFromQuery(query: Record<string, unknown>): AuditFilters {
  const filters: AuditFilters = {}
  const actor = strParam(query.actor_id)
  if (actor) filters.actor_id = actor
  const role = strParam(query.role, 30)
  if (role) filters.actor_role = role
  const outcome = strParam(query.outcome, 10)
  if (outcome && ["ok", "failed", "denied", "aborted"].includes(outcome)) filters.outcome = outcome
  const target = strParam(query.target_id)
  if (target) filters.target_id = target
  const targetType = strParam(query.target_type, 40)
  if (targetType) filters.target_type = targetType
  const action = strParam(query.action, 120)
  if (action) filters.action = { $ilike: `%${action.replace(/[%_]/g, "")}%` }
  if (query.money === "1" || query.money === "true") filters.amount = { $ne: null }
  const from = strParam(query.from, 40)
  const to = strParam(query.to, 40)
  const range: Record<string, Date> = {}
  if (from && !Number.isNaN(Date.parse(from))) range.$gte = new Date(from)
  if (to && !Number.isNaN(Date.parse(to))) range.$lte = new Date(to)
  if (Object.keys(range).length) filters.created_at = range
  return filters
}

export function pageFromQuery(query: Record<string, unknown>, maxLimit = 100) {
  return { limit: intParam(query.limit, 50, 1, maxLimit), offset: intParam(query.offset, 0, 0, 1_000_000) }
}
