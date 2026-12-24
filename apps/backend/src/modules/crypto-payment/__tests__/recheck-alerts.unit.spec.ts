import {
  EXPIRED_PREFIX,
  RECHECK_WINDOW_MS,
  RecheckDeps,
  RecheckSession,
  runRecheck,
  StaffActionPayload,
  staffActionFor,
} from "../lib/recheck"
import type { SessionStateRow, SessionStateStatus } from "../lib/state"
import { memoryStates } from "../testing/memory-ledgers"

// Invented data only.
const NOW = Date.parse("2026-10-11T12:00:00Z")
const MIN = 60_000
const HASH = "0x" + "cd".repeat(32)
const ago = (ms: number) => new Date(NOW - ms).toISOString()

function setup(options: { emit?: (p: StaffActionPayload) => Promise<void>; completeError?: string } = {}) {
  const states = memoryStates()
  const sessions = new Map<string, RecheckSession>()
  const emitted: StaffActionPayload[] = []
  const logs = { info: [] as string[], warn: [] as string[], error: [] as string[] }
  const verifyTx = jest.fn(async () => "awaiting")
  const deps: RecheckDeps = {
    listStates: async (statuses, sinceIso) =>
      states.rows.filter(
        (r) =>
          statuses.includes(r.status) &&
          (!sinceIso || Date.parse(String(r.first_submitted_at)) >= Date.parse(sinceIso))
      ),
    sessionsByIds: async (ids) => new Map(ids.filter((id) => sessions.has(id)).map((id) => [id, sessions.get(id)!])),
    cartsByCollection: async (ids) => new Map(ids.map((id) => [id, { id: `cart_for_${id}` }])),
    verifyTx,
    completeCart: async (cartId) => {
      if (options.completeError) {
        throw new Error(options.completeError)
      }
      return `order_for_${cartId}`
    },
    updateState: async (id, patch) => {
      await states.ledger.updateCryptoSessionStates({ id, ...patch })
    },
    isVerified: (data) => data.verified === true,
    emitStaffAction: options.emit ?? (async (payload) => void emitted.push(payload)),
    logger: {
      info: (m) => logs.info.push(m),
      warn: (m) => logs.warn.push(m),
      error: (m) => logs.error.push(m),
    },
    now: NOW,
    maxAttempts: 1,
  }
  const add = async (id: string, status: SessionStateStatus, data: Record<string, unknown> | null, extra: Partial<SessionStateRow> = {}) => {
    if (data) {
      sessions.set(id, { id, payment_collection_id: `pc_${id}`, data })
    }
    await states.ledger.createCryptoSessionStates({
      payment_session_id: id,
      payment_collection_id: `pc_${id}`,
      cart_id: `cart_${id}`,
      chain: "polygon",
      tx_hash: HASH,
      amount: "10004217",
      status,
      first_submitted_at: ago(10 * MIN),
      ...extra,
    })
  }
  return { deps, states, emitted, logs, add, verifyTx }
}

const pending = { tx: null, verification: null, pending_tx: { hash: HASH, chain: "polygon", submitted_at: ago(MIN) } }

describe("L6: awaiting rows whose 3 h window closed", () => {
  it("are marked expired, logged for staff with ids, and never re-checked", async () => {
    const t = setup()
    await t.add("old", "awaiting", pending, { first_submitted_at: ago(RECHECK_WINDOW_MS + MIN) })
    await t.add("fresh", "awaiting", pending, { first_submitted_at: ago(MIN) })
    const summary = await runRecheck(t.deps)
    expect(summary.expired).toEqual(["old"])
    expect(t.states.byId("old")?.status).toBe("expired")
    expect(t.states.byId("fresh")?.status).toBe("awaiting")
    expect(t.verifyTx).toHaveBeenCalledTimes(1)
    const line = t.logs.error.find((m) => m.startsWith(EXPIRED_PREFIX))!
    expect(line).toContain("payment session old")
    expect(line).toContain("cart cart_old")
    expect(line).toContain("payment collection pc_old")
    expect(line).toContain(HASH)
  })

  it("an expired row whose session is gone is reported as orphaned instead", async () => {
    const t = setup()
    await t.add("gone", "awaiting", null, { first_submitted_at: ago(RECHECK_WINDOW_MS + MIN) })
    const summary = await runRecheck(t.deps)
    expect(summary.orphaned).toEqual(["gone"])
    expect(t.states.byId("gone")?.status).toBe("orphaned")
  })
})

describe("crypto-payment.staff-action-required", () => {
  it("is emitted once per flagged, orphaned or expired row, with ids and a reason", async () => {
    const t = setup({ completeError: "Item out of stock" })
    await t.add("paid", "verified", { verified: true, verification: { signature: "sig" } })
    await t.add("gone", "awaiting", null)
    await t.add("old", "awaiting", pending, { first_submitted_at: ago(RECHECK_WINDOW_MS + MIN) })
    const first = await runRecheck(t.deps)
    expect(first.flagged).toEqual(["paid"])
    expect(t.emitted.map((e) => [e.payment_session_id, e.kind]).sort()).toEqual([
      ["gone", "orphaned_crypto_payment"],
      ["old", "expired_crypto_payment"],
      ["paid", "paid_crypto_needs_action"],
    ])
    const paid = t.emitted.find((e) => e.payment_session_id === "paid")!
    expect(paid).toEqual({
      kind: "paid_crypto_needs_action",
      payment_session_id: "paid",
      cart_id: "cart_paid",
      order_id: null,
      reason: expect.stringMatching(/^completion_failed: .*Item out of stock/),
    })
    for (const id of ["paid", "gone", "old"]) {
      expect(t.states.byId(id)?.alerted_at).toBe(new Date(NOW).toISOString())
    }
    // Next runs: nothing new.
    await runRecheck(t.deps)
    await runRecheck(t.deps)
    expect(t.emitted).toHaveLength(3)
  })

  it("a row orphaned while paid alerts as a paid order needing staff", () => {
    const row = {
      payment_session_id: "ps",
      cart_id: "cart_1",
      status: "orphaned",
      orphan: { status_before: "verified" },
    } as unknown as SessionStateRow
    expect(staffActionFor(row)?.kind).toBe("paid_crypto_needs_action")
    expect(staffActionFor({ ...row, status: "closed" } as SessionStateRow)).toBeNull()
  })

  it("retries on the next run when emitting failed (alerted_at stays empty)", async () => {
    let fail = true
    const sent: string[] = []
    const t = setup({
      emit: async (p) => {
        if (fail) {
          throw new Error("event bus down")
        }
        sent.push(p.payment_session_id)
      },
    })
    await t.add("gone", "awaiting", null)
    await runRecheck(t.deps)
    expect(t.states.byId("gone")?.alerted_at ?? null).toBeNull()
    expect(t.logs.warn.join("\n")).toMatch(/event bus down/)
    fail = false
    await runRecheck(t.deps)
    expect(sent).toEqual(["gone"])
  })
})
