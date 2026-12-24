import { DEFAULT_LIFECYCLE_SETTINGS, type LifecycleSettings } from "../../lifecycle/settings"

// In-memory stand-in for EmailLifecycleModuleService (preferences, suppression list, abandoned-cart state,
// settings). Everything here is invented data.

type Row = Record<string, any>

const time = (v: unknown) => (v instanceof Date ? v.getTime() : typeof v === "string" ? new Date(v).getTime() : Number(v))

function matches(row: Row, filters: Row): boolean {
  return Object.entries(filters).every(([key, want]) => {
    if (want === undefined) {
      return true
    }
    const have = row[key]
    if (want && typeof want === "object" && !Array.isArray(want) && !(want instanceof Date)) {
      // operators as Medusa's filters use them: { $lte: date }, { $gt: date }
      return Object.entries(want as Row).every(([op, value]) => {
        // Dates and ISO strings compare as times; ids and other strings compare as strings.
        const isDate = have instanceof Date || value instanceof Date
        const a: any = isDate ? time(have) : have
        const b: any = isDate ? time(value) : value
        if (op === "$lte") return a <= b
        if (op === "$lt") return a < b
        if (op === "$gt") return a > b
        if (op === "$gte") return a >= b
        throw new Error(`fake does not support ${op}`)
      })
    }
    if (Array.isArray(want)) {
      return want.includes(have)
    }
    if (want === null) {
      return have === null || have === undefined
    }
    return have === want
  })
}

function table(prefix: string) {
  const rows = new Map<string, Row>()
  let n = 0
  return {
    rows,
    list: async (filters: Row = {}, config: Row = {}) => {
      const order = Object.entries((config.order ?? {}) as Row)
      const found = [...rows.values()].filter((r) => matches(r, filters))
      if (order.length) {
        found.sort((a, b) => {
          for (const [key, dir] of order) {
            const x = time(a[key]) , y = time(b[key])
            const cmp = Number.isNaN(x) || Number.isNaN(y) ? String(a[key]).localeCompare(String(b[key])) : x - y
            if (cmp !== 0) return dir === "DESC" ? -cmp : cmp
          }
          return 0
        })
      }
      const skip = config.skip ?? 0
      return found.slice(skip, skip + (config.take ?? 1000))
    },
    create: async (data: Row, unique?: string) => {
      if (unique && [...rows.values()].some((r) => r[unique] === data[unique])) {
        throw new Error(`duplicate key value violates unique constraint ${prefix}_${unique}`)
      }
      const row = { id: `${prefix}_${String(++n).padStart(6, "0")}`, created_at: new Date(), ...data }
      rows.set(row.id, row)
      return row
    },
    update: async (data: Row) => {
      const row = rows.get(data.id)
      if (!row) {
        throw new Error("not found")
      }
      Object.assign(row, data)
      return row
    },
    remove: async (id: string) => {
      rows.delete(id)
    },
  }
}

export function fakeLifecycleService(settings: Partial<LifecycleSettings> = {}) {
  const prefs = table("emlp")
  const supp = table("emls")
  const carts = table("abc")
  const stock = table("stka")
  let current: LifecycleSettings = { ...DEFAULT_LIFECYCLE_SETTINGS, key: "default", ...settings } as LifecycleSettings
  const service = {
    listEmailPreferences: prefs.list,
    createEmailPreferences: (d: Row) =>
      prefs.create({ marketing: "none", cart_reminders: true, stock_alerts: true, reorder_reminders: true, ...d }, "email"),
    updateEmailPreferences: prefs.update,
    listEmailSuppressions: supp.list,
    createEmailSuppressions: (d: Row) => supp.create(d, "email"),
    deleteEmailSuppressions: supp.remove,
    listAbandonedCarts: carts.list,
    createAbandonedCarts: (d: Row) => carts.create({ reminders_sent: 0, send_failures: 0, ...d }, "cart_id"),
    updateAbandonedCarts: carts.update,
    listStockAlerts: stock.list,
    // one live request per address and variant (the unique index in the migration)
    createStockAlerts: async (d: Row) => {
      if ([...stock.rows.values()].some((r) => r.email === d.email && r.variant_id === d.variant_id)) {
        throw new Error("duplicate key value violates unique constraint stock_alert_email_variant")
      }
      return stock.create({ status: "pending", ...d })
    },
    updateStockAlerts: stock.update,
    listLifecycleSettings: async (filters: Row = {}) => filters.key && filters.key !== "default" ? [] : [current],
    updateLifecycleSettings: async (patch: Row) => {
      current = { ...current, ...patch }
      return current
    },
    getSettings: async () => current,
    saveSettings: async (patch: Partial<LifecycleSettings>) => {
      current = { ...current, ...patch }
      return current
    },
  }
  return { service, prefs: prefs.rows, suppressions: supp.rows, carts: carts.rows, stock: stock.rows }
}
