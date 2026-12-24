import type { Knex } from "knex"
import NotificationModuleService from "@medusajs/notification/dist/services/notification-module-service"
import StaffModuleService from "../../service"

type Adapter = { connection: Knex; execute: (sql: string, args?: unknown[]) => Promise<Array<Record<string, unknown>>> }
export function repository(connection: Knex, committed?: () => Promise<void>) {
  const adapter = (db: Knex): Adapter => ({ connection: db, execute: async (sql, args = []) => (await db.raw(sql, args as never)).rows })
  return {
    getFreshManager: () => adapter(connection), serialize: async (value: unknown) => value,
    transaction: async (action: (manager: Adapter) => Promise<unknown>) => {
      const result = await connection.transaction((tx) => action(adapter(tx)))
      if (committed) await committed()
      return result
    },
  }
}

export function staffModule(connection: Knex) {
  return new (StaffModuleService as unknown as new (container: object) => StaffModuleService)({ baseRepository: repository(connection) })
}

export function notificationModule(db: Knex, hooks: { committed?: () => Promise<void>; accepted?: () => Promise<void> } = {}) {
  const list = async (filters: Record<string, unknown>, _config?: unknown, context?: { transactionManager?: Adapter }) => {
    const query = (context?.transactionManager?.connection ?? db)("notification_dispatch")
    for (const column of ["idempotency_key", "status"]) {
      const value = filters[column]
      if (Array.isArray(value)) query.whereIn(column, value)
      else if (value && typeof value === "object") query.where(column, "like", (value as { $like: string }).$like)
      else if (value) query.where(column, value)
    }
    if (typeof filters.to === "string") query.whereRaw("payload->>'to' = ?", [filters.to])
    if (filters.template) query.whereRaw("payload->>'template' = any(?)", [Array.isArray(filters.template) ? filters.template : [filters.template]])
    if (filters.created_at) query.where("created_at", ">=", (filters.created_at as { $gte: Date }).$gte)
    const rows = await query.orderBy("created_at", "asc")
    return rows.map((row) => ({ ...row.payload, ...row }))
  }
  const update = async (values: Record<string, unknown> | Array<Record<string, unknown>>, context?: { transactionManager?: Adapter }) => {
    const output: Record<string, unknown>[] = []
    for (const value of Array.isArray(values) ? values : [values]) {
      const connection = context?.transactionManager?.connection ?? db
      const [row] = await connection("notification_dispatch").where({ id: value.id }).update({
        ...(value.idempotency_key ? { idempotency_key: value.idempotency_key } : {}),
        ...(value.status ? { status: value.status } : {}),
      }).returning("*")
      if (!row) throw new Error("Missing notification row")
      output.push({ ...row.payload, ...row })
    }
    return output
  }
  const native = new (NotificationModuleService as unknown as new (container: object, options: object) => NotificationModuleService)({
    baseRepository: repository(db, hooks.committed),
    notificationService: { list, update, create: async (values: Array<Record<string, unknown>>, context: { transactionManager: Adapter }) => {
      const rows = await context.transactionManager.connection("notification_dispatch").insert(values.map((value) => ({
        id: value.id, idempotency_key: value.idempotency_key, status: "pending", payload: value,
      }))).returning("*")
      return rows.map((row) => ({ ...row.payload, ...row }))
    } },
    notificationProviderService: {
      getProviderForChannels: async () => [{ id: "resend", channels: ["email"], is_enabled: true }],
      send: async (_provider: unknown, value: { idempotency_key: string }) => {
        // This is a local idempotent provider stand-in. No email or paid network request is made.
        await db("provider_delivery").insert({ key: value.idempotency_key }).onConflict("key").ignore()
        if (hooks.accepted) await hooks.accepted()
        return { id: "test_receipt" }
      },
    },
  }, {})
  Object.assign(native, { listNotifications: list, updateNotifications: update })
  return native
}


/** Shared by the parent and killed sender, including current email privacy/locking dependencies. */
export function alertScope(staff: StaffModuleService, notification: NotificationModuleService) {
  return { resolve: (key: string) => {
    if (key === "staff") return staff
    if (key === "notification") return notification
    if (key === "locking") return { execute: async (_key: string, action: () => Promise<unknown>) => action() }
    if (key === "emailLifecycle") return { listEmailSuppressions: async () => [] }
    return { info: () => undefined, warn: () => undefined, error: () => undefined }
  } }
}
