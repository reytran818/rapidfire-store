import type { ForecastingService } from "../store"

// In-memory stand-in for the forecasting module service: equality, array
// ("in") and $lt / $gte filters, order, take and select, like the Medusa
// service methods the store uses.

type Row = Record<string, unknown> & { id: string }

function matches(row: Row, filters: Record<string, unknown> = {}): boolean {
  return Object.entries(filters).every(([key, cond]) => {
    const value = row[key]
    if (Array.isArray(cond)) return cond.includes(value)
    if (cond && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as { $lt?: unknown; $gte?: unknown; $nin?: unknown[] }
      if (c.$nin !== undefined && c.$nin.includes(value)) return false
      if (c.$lt !== undefined && !((value as string) < (c.$lt as string))) return false
      if (c.$gte !== undefined && !((value as string) >= (c.$gte as string))) return false
      return true
    }
    return value === cond
  })
}

export function fakeForecastingService() {
  const tables: Record<string, Row[]> = {}
  let seq = 0
  const table = (name: string) => (tables[name] ??= [])

  const list = (name: string) => async (filters?: Record<string, unknown>, config: Record<string, unknown> = {}) => {
    let rows = table(name).filter((r) => matches(r, filters))
    const order = config.order as Record<string, "ASC" | "DESC"> | undefined
    if (order) {
      const [key, dir] = Object.entries(order)[0]
      rows = [...rows].sort((a, b) => {
        const va = a[key] instanceof Date ? (a[key] as Date).getTime() : (a[key] as string)
        const vb = b[key] instanceof Date ? (b[key] as Date).getTime() : (b[key] as string)
        return (va < vb ? -1 : va > vb ? 1 : 0) * (dir === "DESC" ? -1 : 1)
      })
    }
    if (typeof config.take === "number") rows = rows.slice(0, config.take)
    return rows.map((r) => structuredClone(r))
  }
  const create = (name: string) => async (data: Record<string, unknown> | Record<string, unknown>[]) => {
    const many = Array.isArray(data)
    const created = (many ? data : [data]).map((d) => {
      // Like Medusa: a caller-supplied id is kept.
      const row = { ...structuredClone(d), id: typeof d.id === "string" ? d.id : `${name}_${++seq}` } as Row
      table(name).push(row)
      return structuredClone(row)
    })
    return many ? created : created[0]
  }
  const update = (name: string) => async (data: Record<string, unknown> | Record<string, unknown>[]) => {
    const many = Array.isArray(data)
    const updated = (many ? data : [data]).map((d) => {
      const row = table(name).find((r) => r.id === d.id)
      if (!row) throw new Error(`${name} ${d.id} not found`)
      Object.assign(row, structuredClone(d))
      return structuredClone(row)
    })
    return many ? updated : updated[0]
  }
  const remove = (name: string) => async (ids: string | string[]) => {
    const set = new Set(Array.isArray(ids) ? ids : [ids])
    tables[name] = table(name).filter((r) => !set.has(r.id))
  }

  // Mirrors the module's transactional replace: build() sees the current row,
  // the old row is removed and the new one created in one step.
  const replaceSetting = async (scope: string, build: (current: Row | null) => unknown, updatedBy: string | null) => {
    const row = table("setting").find((r) => r.scope === scope) ?? null
    const data = build(row ? structuredClone(row) : null)
    tables["setting"] = table("setting").filter((r) => r !== row)
    await service.createForecastSettings({ scope, data, updated_by: updatedBy })
    return data
  }
  const replaceBrief = async (weekKey: string, build: (current: Row | null) => Record<string, unknown>) => {
    const row = table("brief").find((r) => r.week_key === weekKey) ?? null
    const data = build(row ? structuredClone(row) : null)
    tables["brief"] = table("brief").filter((r) => r !== row)
    return service.createForecastBriefs({ ...data, week_key: weekKey })
  }

  const service: ForecastingService = {
    replaceForecastSetting: replaceSetting,
    replaceForecastBrief: replaceBrief,
    listForecastSettings: list("setting"),
    createForecastSettings: create("setting"),
    updateForecastSettings: update("setting"),
    deleteForecastSettings: remove("setting"),
    listForecastRuns: list("run"),
    createForecastRuns: create("run"),
    listForecastItemRows: list("item"),
    createForecastItemRows: create("item"),
    deleteForecastItemRows: remove("item"),
    listForecastStockDays: list("stock"),
    createForecastStockDays: create("stock"),
    updateForecastStockDays: update("stock"),
    deleteForecastStockDays: remove("stock"),
    listForecastBriefs: list("brief"),
    createForecastBriefs: create("brief"),
    updateForecastBriefs: update("brief"),
    deleteForecastBriefs: remove("brief"),
    listSearchDemands: list("search"),
    createSearchDemands: create("search"),
    updateSearchDemands: update("search"),
  }
  return { service, tables: () => tables, table }
}
