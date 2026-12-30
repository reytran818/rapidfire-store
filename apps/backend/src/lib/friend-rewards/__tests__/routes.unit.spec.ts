import { GET as overview, POST as saveSettings } from "../../../api/admin/rewards/settings/friends/route"
import { GET as history } from "../../../api/admin/loyalty/friends/route"
import { POST as refuse } from "../../../api/admin/loyalty/friends/[id]/refuse/route"
import { exportBundle } from "../../data-requests/privacy"
import { POST } from "../../../api/store/friend-visit/route"
import { friendRoutes } from "../rate-limits"
import { matchRoute } from "../../staff/route-policy"
import { suggestions } from "../rules"

function response() {
  return { setHeader: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn(), locals: {} as Record<string, unknown> }
}

it("returns no ticket when off and never confirms which code matched", async () => {
  const visit = async (code: string, enabled: boolean) => {
    const res = response()
    const execute = jest.fn(async (sql: string) => sql.includes("friend_setting")
      ? [{ settings: { ...suggestions, enabled }, spendable: true, epoch: new Date(0) }]
      : [])
    const scope = { resolve: () => ({ friendTransaction: (work: Function) => work({ execute }) }) }
    await POST({ scope, body: { code } } as never, res as never)
    expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "private, no-store")
    return res.json.mock.calls[0][0]
  }
  expect(await visit("bad", false)).toEqual({ offer: null })
  const a = await visit("bad", true)
  const b = await visit("ABCDEF123456", true)
  expect(a.offer).toEqual(b.offer)
  expect(a.ticket).toHaveLength(64)
  expect(b.ticket).toHaveLength(64)
  expect(a.ticket).not.toEqual(b.ticket)
})

it("caps the body and throttles the proxy's last address even if the first changes", async () => {
  const route = friendRoutes[0]
  expect(route.bodyParser.sizeLimit).toBe("1kb")
  const res = response()
  const next = jest.fn()
  for (let n = 0; n < 31; n++) {
    await route.middlewares[0]({ socket: { remoteAddress: "127.0.0.1" },
      headers: { "x-forwarded-for": `192.0.2.${n}, 203.0.113.1` } } as never, res as never, next)
  }
  expect(next).toHaveBeenCalledTimes(30)
  expect(res.status).toHaveBeenCalledWith(429)
})

it("uses the audited rewards permission for each staff action", () => {
  const settings = "/admin/rewards/settings/friends"
  const rows = "/admin/loyalty/friends"
  expect(matchRoute("GET", settings).permission).toBe("marketing.view")
  expect(matchRoute("GET", settings).policy).toMatchObject({ alsoRequires: ["customers.view"] })
  expect(matchRoute("GET", rows).permission).toBe("customers.view")
  expect(matchRoute("POST", settings).policy).toMatchObject({ permission: "rewards.settings", action: "rewards.settings_changed" })
  expect(matchRoute("POST", rows + "/id/refuse").policy).toMatchObject({ permission: "rewards.adjust", action: "rewards.adjusted" })
})

it("refuses only outstanding referrals with a controlled reason and returns a conflict after release", async () => {
  const id = "12345678-1234-4321-abcd-123456789abc"
  const execute = jest.fn().mockResolvedValueOnce([{ id }]).mockResolvedValueOnce([])
  const scope = { resolve: () => ({ friendTransaction: (work: Function) => work({ execute }) }) }
  const request = (reason: string) => ({ scope, params: { id }, body: { reason } }) as never
  const res = response()
  await expect(refuse(request("free text"), res as never)).rejects.toThrow()
  expect(execute).not.toHaveBeenCalled()
  await refuse(request("shared_household"), res as never)
  expect(execute).toHaveBeenCalledWith(expect.stringContaining("state in ('joined','ordered','pending')"), ["shared_household", id])
  expect(res.json).toHaveBeenCalledWith({ ok: true })
  expect(res.locals.staffAudit).toMatchObject({ action: "friend_referrals.refused", targetId: id, changes: { reason: "shared_household" } })
  await refuse(request("shared_household"), res as never)
  expect(res.status).toHaveBeenCalledWith(409)
})

it("exports points in cents and leaves internal referral keys and legacy mirrors out", () => {
  const { data } = exportBundle({
    loyalty_accounts: [{ id: "account", store_credit_cents: 1250, points_balance: 13 }],
    loyalty_ledger: [{ account_id: "account", delta_credit_cents: -125, delta_points: -1, idempotency_key: "private" }],
  })
  expect(data.loyalty_accounts[0].points_balance).toBe(1250)
  expect(data.loyalty_ledger[0].delta_points).toBe(-125)
  expect(JSON.stringify(data)).not.toContain("private")
})

it("limits staff search to a single exact ID and keeps the response private", async () => {
  const execute = jest.fn().mockResolvedValue([])
  const scope = { resolve: () => ({ friendTransaction: (work: Function) => work({ execute }) }) }
  const lookup = (reference: unknown) => ({ scope, query: { reference } }) as never
  const res = response()
  await expect(history(lookup(["a", "b"]), res as never)).rejects.toThrow()
  await expect(history(lookup("invalid address"), res as never)).rejects.toThrow()
  await history(lookup("cus_123"), res as never)
  expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "private, no-store")
  expect(execute).toHaveBeenCalledWith(expect.any(String), expect.arrayContaining(["cus_123"]))
})

it("keeps the settings read to programme terms and aggregate counts", async () => {
  const totals = { joined: 3, pending: 2, earned: 1, points: "2000" }
  const execute = jest.fn(async (sql: string) => {
    if (sql.includes("friend_setting")) return [{ settings: suggestions, epoch: null, spendable: false }]
    if (!sql.includes("friend_reward")) return []
    expect(sql).not.toMatch(/customer_id|order_id|sender_id|friend_id|select \*/i)
    return [totals]
  })
  const scope = { resolve: () => ({ friendTransaction: (work: Function) => work({ execute }) }) }
  const res = response()
  await overview({ scope } as never, res as never)
  expect(res.json).toHaveBeenCalledWith({ terms: suggestions, epoch: null, spendable: false, active: false, totals })
})

it("saves the terms inside their limits and writes what changed to the activity log, numbers only", async () => {
  const saved: string[] = []
  const execute = jest.fn(async (sql: string, params?: unknown[]) => {
    if (sql.includes("select settings")) return [{ settings: suggestions, spendable: true, epoch: null }]
    if (sql.includes("select count")) return [{ joined: 0, pending: 0, earned: 0, points: 0 }]
    if (sql.includes("insert into friend_setting")) saved.push(String(params?.[0]))
    return []
  })
  const scope = { resolve: () => ({ friendTransaction: (work: Function) => work({ execute }) }) }
  const res = response()
  await saveSettings({ scope, body: { ...suggestions, enabled: true, minimum: 7500, hold: 7 } } as never, res as never)
  expect(JSON.parse(saved[0])).toMatchObject({ enabled: true, minimum: 7500, hold: 7, sender: 1000, friend: 1000 })
  expect(res.locals.staffAudit).toMatchObject({
    action: "friend_referrals.settings_changed",
    changes: { enabled: { from: false, to: true }, minimum: { from: 5000, to: 7500 }, hold: { from: 14, to: 7 } },
  })
  for (const bad of [{ sender: 0 }, { sender: 10001 }, { hold: 91 }, { window: 0 }, { monthly: 60, lifetime: 50 }, { minimum: 50 }]) {
    await expect(saveSettings({ scope, body: { ...suggestions, ...bad } } as never, response() as never)).rejects.toThrow()
  }
  expect(saved).toHaveLength(1)
})

describe("saving the programme terms", () => {
  const stored = { ...suggestions, enabled: true }
  const run = async (body: Record<string, unknown>) => {
    const calls: string[] = []
    const transaction = jest.fn((work: Function) => work({
      execute: async (sql: string) => {
        calls.push(sql)
        return sql.includes("friend_setting") && sql.includes("with f") ? [{ settings: stored, epoch: null, spendable: true }] : []
      },
    }))
    const res = response()
    await saveSettings({ scope: { resolve: () => ({ friendTransaction: transaction }) }, body } as never, res as never)
    return { calls, transaction, res }
  }

  it("writes no activity entry when nothing changed", async () => {
    const { res } = await run(stored)
    expect(res.locals.staffAudit).toBeUndefined()
    expect(res.json).toHaveBeenCalled()
  })

  it("records what changed, from the value read in the same transaction and under the same lock as the save", async () => {
    const { res, calls, transaction } = await run({ ...stored, sender: stored.sender + 100 })
    expect(transaction).toHaveBeenCalledTimes(1)
    const lock = calls.findIndex(sql => sql.includes("pg_advisory_xact_lock"))
    const read = calls.findIndex(sql => sql.includes("with f"))
    const write = calls.findIndex(sql => sql.includes("insert into friend_setting"))
    expect(lock).toBeGreaterThanOrEqual(0)
    expect(lock).toBeLessThan(read)
    expect(read).toBeLessThan(write)
    expect(res.locals.staffAudit).toMatchObject({ changes: { sender: { from: stored.sender, to: stored.sender + 100 } } })
  })
})
