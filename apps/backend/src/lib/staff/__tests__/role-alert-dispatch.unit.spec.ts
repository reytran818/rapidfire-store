import NotificationModuleService from "@medusajs/notification/dist/services/notification-module-service"
import { retryStaffRoleAlerts } from "../role-change"
import { alertRoleChange } from "../alerts"
import { digest } from "../../email/send"
import { STAFF_SECURITY_TEMPLATE } from "../security-email"

let mockProvider = "resend"

jest.mock("../../email/config", () => {
  const actual = jest.requireActual("../../email/config")
  return { ...actual, loadEmailRuntimeConfig: () => actual.loadEmailRuntimeConfig({ NODE_ENV: "test", EMAIL_PROVIDER: mockProvider, EMAIL_DEV_ALLOWLIST: "security@example.com", STAFF_ALERT_EMAILS: "security@example.com", MEDUSA_BACKEND_URL: "http://127.0.0.1:12010", STOREFRONT_URL: "http://127.0.0.1:12011" }) }
})

type Row = { id: string; idempotency_key: string; status: string; created_at: Date }

function fixture(status = "pending") {
  const key = `${STAFF_SECURITY_TEMPLATE}:role:grant_1:${digest("security@example.com", 10)}`
  const rows: Row[] = [{ id: "abandoned", idempotency_key: key, status, created_at: new Date() }]
  const sends = new Set<string>()
  const dispatch = jest.fn(async (_provider: unknown, notification: Row) => { sends.add(notification.idempotency_key); return { id: "external_1" } })
  const list = async (filters: Record<string, unknown>) => rows.filter((row) =>
    (!filters.idempotency_key || (Array.isArray(filters.idempotency_key) ? filters.idempotency_key.includes(row.idempotency_key) : (typeof filters.idempotency_key === "object" ? row.idempotency_key.startsWith(key) : filters.idempotency_key === row.idempotency_key))) &&
    (!filters.status || (Array.isArray(filters.status) ? filters.status.includes(row.status) : filters.status === row.status)))
  const update = async (data: Row | Row[]) => (Array.isArray(data) ? data : [data]).map((entry) => {
    const row = rows.find((row) => row.id === entry.id)
    if (!row) throw new Error("Cannot update a missing notification")
    Object.assign(row, entry)
    return row
  })
  const repository = { getFreshManager: () => ({}), serialize: async (value: unknown) => value, transaction: async (action: (tx: unknown) => Promise<unknown>) => action({}) }
  const native = new (NotificationModuleService as unknown as new (container: object, options: object) => NotificationModuleService)({
    baseRepository: repository,
    notificationService: { list, update, create: async (data: Row[]) => { const created = data.map((row) => ({ ...row, created_at: new Date(), status: "pending" })); rows.push(...created); return created } },
    notificationProviderService: { getProviderForChannels: async () => [{ id: "resend", is_enabled: true, channels: ["email"] }], send: dispatch },
  }, {})
  Object.assign(native, { listNotifications: list, updateNotifications: update })
  const pending = [{ id: "grant_1", actor_id: "owner", target_user_id: "target", from_role: "support", to_role: "owner" }]
  let tail = Promise.resolve()
  const deliver = jest.fn(async (id: string, action: () => Promise<boolean>) => {
    const previous = tail
    let release!: () => void
    tail = new Promise<void>((resolve) => { release = resolve })
    await previous
    try { if (pending.some((row) => row.id === id) && await action() === true) pending.splice(0, 1) } finally { release() }
  })
  const attempts = new Map<string, { state: string; provider_receipt?: string | null }>()
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  const scope = { resolve: (name: string) => {
    if (name === "locking") return { execute: async (_key: string, action: () => Promise<unknown>) => action() }
    if (name === "emailLifecycle") return { listEmailSuppressions: async () => [] }
    if (name === "notification") return native
    if (name === "staff") return { roleAlertAttempt: async (key: string) => attempts.get(key), prepareRoleAlertAttempt: async (key: string) => { if (!attempts.has(key)) attempts.set(key, { state: "prepared" }) }, markRoleAlertAttempt: async (key: string, state: string, receipt: string | null = null) => { attempts.set(key, { state, provider_receipt: receipt }) }, pendingRoleAlerts: async () => [...pending], deliverRoleAlert: deliver, markRoleAlertDelivered: async () => { pending.splice(0, 1) } }
    if (name === "logger") return logger
    throw new Error(`Unexpected service ${name}`)
  } }
  return { scope, rows, pending, dispatch, sends, key, logger, attempts }
}

it("recovers death after Medusa committed pending but before provider dispatch using the real notification implementation", async () => {
  const f = fixture()
  await retryStaffRoleAlerts(f.scope)
  expect(f.dispatch).toHaveBeenCalledTimes(1)
  expect(f.dispatch.mock.calls[0][1].idempotency_key).toBe(f.key)
  expect(f.pending).toHaveLength(0)
  expect(f.rows.find((row) => row.idempotency_key === f.key)?.status).toBe("success")
})

it("lets only one of two senders dispatch the same grant", async () => {
  const f = fixture()
  await Promise.all([retryStaffRoleAlerts(f.scope), retryStaffRoleAlerts(f.scope)])
  expect(f.dispatch).toHaveBeenCalledTimes(1)
  expect(f.sends.size).toBe(1)
  expect(f.pending).toHaveLength(0)
})

it("settles a successful notification without sending after death before marking the outbox", async () => {
  const f = fixture("success")
  await retryStaffRoleAlerts(f.scope)
  expect(f.dispatch).not.toHaveBeenCalled()
  expect(f.pending).toHaveLength(0)
})


beforeEach(() => { mockProvider = "resend" })

it.each(["pending", "failure"])("retries an ambiguous %s attempt beyond the provider deduplication window", async (status) => {
  const f = fixture(status)
  f.rows[0].created_at = new Date(Date.now() - 25 * 60 * 60_000)
  await retryStaffRoleAlerts(f.scope)
  expect(f.dispatch).toHaveBeenCalledTimes(1)
  expect(f.pending).toHaveLength(0)
  expect(f.attempts.get(f.key)).toEqual({ state: "accepted", provider_receipt: "external_1" })
})

it("retries ambiguous sends for a provider without request idempotency", async () => {
  mockProvider = "sendgrid"
  const f = fixture()
  await retryStaffRoleAlerts(f.scope)
  expect(f.dispatch).toHaveBeenCalledTimes(1)
  expect(f.pending).toHaveLength(0)
  expect(f.attempts.get(f.key)).toEqual({ state: "accepted", provider_receipt: "external_1" })
})

it("retries an old superseded attempt when a crash left the original notification key empty", async () => {
  const f = fixture()
  f.rows[0].idempotency_key = `${f.key}:superseded:abandoned`
  f.rows[0].created_at = new Date(Date.now() - 25 * 60 * 60_000)
  await retryStaffRoleAlerts(f.scope)
  expect(f.dispatch).toHaveBeenCalledTimes(1)
  expect(f.pending).toHaveLength(0)
  expect(f.attempts.get(f.key)).toEqual({ state: "accepted", provider_receipt: "external_1" })
})

it("leaves the pending key owned when the recipient is throttled", async () => {
  const f = fixture()
  for (let i = 0; i < 5; i++) f.rows.push({ id: `other_${i}`, idempotency_key: `other_${i}`, status: "success", created_at: new Date() })
  await retryStaffRoleAlerts(f.scope)
  expect(f.dispatch).not.toHaveBeenCalled()
  expect(f.rows[0].idempotency_key).toBe(f.key)
  expect(f.pending).toHaveLength(1)
})


it("recovers a crash before dispatch beyond the cutoff using durable evidence of no provider attempt", async () => {
  const f = fixture()
  f.rows[0].created_at = new Date(Date.now() - 25 * 60 * 60_000)
  f.attempts.set(f.key, { state: "prepared" })
  await retryStaffRoleAlerts(f.scope)
  expect(f.dispatch).toHaveBeenCalledTimes(1)
  expect(f.dispatch.mock.calls[0][1].idempotency_key).toBe(f.key)
  expect(f.pending).toHaveLength(0)
})

it.each(["resend", "sendgrid"])("reconciles %s provider acceptance after death without resending", async (provider) => {
  mockProvider = provider
  const f = fixture()
  f.rows[0].created_at = new Date(Date.now() - 25 * 60 * 60_000)
  f.attempts.set(f.key, { state: "accepted" })
  await retryStaffRoleAlerts(f.scope)
  expect(f.dispatch).not.toHaveBeenCalled()
  expect(f.pending).toHaveLength(0)
})

it.each(["resend", "sendgrid"])("retries an ambiguous %s grant in reconciliation mode and journals its receipt", async (provider) => {
  mockProvider = provider
  const f = fixture()
  f.rows[0].created_at = new Date(Date.now() - 25 * 60 * 60_000)
  f.attempts.set(f.key, { state: "dispatched" })
  const deliver = () => alertRoleChange(f.scope, { actorId: "owner", targetUserId: "target", from: "support", to: "owner", entryId: "grant_1" }, true)
  f.dispatch.mockRejectedValueOnce(new Error("provider timeout after acceptance"))
  expect(await deliver()).not.toBe(true)
  expect(await deliver()).toBe(true)
  expect(f.dispatch).toHaveBeenCalledTimes(2)
  expect(f.dispatch.mock.calls.every((call) => call[1].idempotency_key === f.key)).toBe(true)
  expect(f.attempts.get(f.key)).toEqual({ state: "accepted", provider_receipt: "external_1" })
  expect(await deliver()).toBe(true)
  expect(f.dispatch).toHaveBeenCalledTimes(2)
})
