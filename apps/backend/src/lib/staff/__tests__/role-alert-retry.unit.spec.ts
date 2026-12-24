import { reportCommittedRoleChange, retryStaffRoleAlerts } from "../role-change"
import { sendEmail } from "../../email/send"

jest.mock("../../email/config", () => {
  const actual = jest.requireActual("../../email/config")
  return { ...actual, loadEmailRuntimeConfig: () => actual.loadEmailRuntimeConfig({ NODE_ENV: "test", EMAIL_PROVIDER: "none", STAFF_ALERT_EMAILS: "security@example.com" }) }
})
jest.mock("../../email/send", () => ({ ...jest.requireActual("../../email/send"), sendEmail: jest.fn() }))

function fixture(confirmedDuplicate = true) {
  const pending = [{ id: "audit_grant", actor_id: "user_owner", target_user_id: "user_target", from_role: "support", to_role: "owner" }]
  const mark = jest.fn(async (id: string) => { const index = pending.findIndex((alert) => alert.id === id); if (index !== -1) pending.splice(index, 1) })
  const scope = { resolve: (key: string) => {
    if (key === "staff") return { pendingRoleAlerts: async () => [...pending], deliverRoleAlert: async (id: string, send: () => Promise<boolean>) => { if (await send() === true) await mark(id) }, markRoleAlertDelivered: mark }
    if (key === "notification") return { listNotifications: async (filter: { idempotency_key?: string; status?: string }) => typeof filter.idempotency_key === "string" && filter.status === "success" && confirmedDuplicate ? [{ id: "notification_sent", status: "success" }] : [] }
    if (key === "logger") return { warn: jest.fn() }
    throw new Error(`Unexpected service ${key}`)
  } }
  return { scope, pending, mark }
}

beforeEach(() => jest.clearAllMocks())

it("keeps a failed delivery pending and retries the original committed grant", async () => {
  const f = fixture()
  jest.mocked(sendEmail).mockResolvedValueOnce({ status: "failed", reason: "delivery unavailable" }).mockResolvedValueOnce({ status: "sent" })
  await reportCommittedRoleChange(f.scope, "user_target", "owner", "user_owner", { before: "support", changed: true, entryId: "audit_grant" })
  expect(f.pending).toHaveLength(1)
  expect(f.mark).not.toHaveBeenCalled()
  await retryStaffRoleAlerts(f.scope)
  expect(f.pending).toHaveLength(0)
  expect(sendEmail).toHaveBeenCalledTimes(2)
  const deliveries = jest.mocked(sendEmail).mock.calls
  expect(deliveries[0][1].idempotencyKey).toBe(deliveries[1][1].idempotencyKey)
})

it.each(["EMAIL_PROVIDER=none", "not on EMAIL_DEV_ALLOWLIST"])("retains alerts when delivery is skipped for %s", async (reason) => {
  const f = fixture()
  jest.mocked(sendEmail).mockResolvedValue({ status: "skipped", reason })
  await retryStaffRoleAlerts(f.scope)
  expect(f.pending).toHaveLength(1)
  expect(f.mark).not.toHaveBeenCalled()
})

it("settles an already delivered alert after a process died before marking it", async () => {
  const f = fixture()
  jest.mocked(sendEmail).mockResolvedValue({ status: "skipped", reason: "duplicate" })
  await retryStaffRoleAlerts(f.scope)
  expect(f.pending).toHaveLength(0)
})

it("does not let an unexpected delivery exception erase the committed alert", async () => {
  const f = fixture()
  jest.mocked(sendEmail).mockRejectedValue(new Error("module unavailable"))
  await retryStaffRoleAlerts(f.scope)
  expect(f.pending).toHaveLength(1)
})


it("keeps a concurrent duplicate pending until notification delivery is confirmed", async () => {
  const f = fixture(false)
  jest.mocked(sendEmail).mockResolvedValue({ status: "skipped", reason: "duplicate" })
  await retryStaffRoleAlerts(f.scope)
  expect(f.pending).toHaveLength(1)
  expect(f.mark).not.toHaveBeenCalled()
})
