import {
  AUTHORIZED_RETRY_AFTER_MS,
  COMPLETE_CART_LOCK_TTL_MS,
  ORPHANED_PREFIX,
  RecheckCandidate,
  RecheckCursor,
  RECHECK_WINDOW_MS,
  RecheckDeps,
  RecheckSession,
  recheckCandidate,
  rotateFromCursor,
  runRecheck,
  STAFF_ACTION_PREFIX,
} from "../lib/recheck"
import type { SessionStateRow, SessionStateStatus } from "../lib/state"
import { memoryStates } from "../testing/memory-ledgers"

const NOW = Date.parse("2026-10-11T12:00:00Z")
const HASH = "0x" + "ab".repeat(32)
const MIN = 60_000
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const hashN = (n: number) => "0x" + n.toString(16).padStart(64, "0")

describe("recheckCandidate", () => {
  it("returns nothing when no transaction was submitted", () => {
    expect(recheckCandidate({ id: "ps_1", data: { tx: null } })).toBeNull()
  })

  it("skips sessions that are already verified", () => {
    const session = {
      id: "ps_1",
      data: {
        tx: { hash: HASH, chain: "polygon", status: "confirmed" },
        verification: { signature: "sig", verified_at: new Date(NOW).toISOString() },
      },
    }
    expect(recheckCandidate(session)).toBeNull()
  })

  it("re-checks a mined transaction waiting for confirmations, or a hash not on-chain yet", () => {
    expect(
      recheckCandidate({ id: "ps_1", data: { tx: { hash: HASH, chain: "polygon", status: "pending" } } })
    ).toEqual({ payment_session_id: "ps_1", chain: "polygon", tx_hash: HASH })
    expect(
      recheckCandidate({
        id: "ps_2",
        data: { tx: null, pending_tx: { hash: HASH, chain: "ethereum", submitted_at: ago(MIN) } },
      })
    ).toEqual({ payment_session_id: "ps_2", chain: "ethereum", tx_hash: HASH })
  })
})

describe("rotateFromCursor", () => {
  const row = (id: string, first: number) =>
    ({ id, first_submitted_at: new Date(first).toISOString() }) as SessionStateRow
  const rows = [row("c", 3), row("a", 1), row("b", 2), row("d", 4)]

  it("orders by first submission and resumes after the cursor, wrapping around", () => {
    expect(rotateFromCursor(rows, null).map((r) => r.id)).toEqual(["a", "b", "c", "d"])
    expect(rotateFromCursor(rows, { first_submitted_at: 2, id: "b" }).map((r) => r.id)).toEqual([
      "c",
      "d",
      "a",
      "b",
    ])
    // The cursor row itself is gone: resume at the next later one.
    expect(rotateFromCursor(rows, { first_submitted_at: 2, id: "zz" }).map((r) => r.id)).toEqual([
      "c",
      "d",
      "a",
      "b",
    ])
    expect(rotateFromCursor(rows, { first_submitted_at: 9, id: "x" }).map((r) => r.id)).toEqual([
      "a",
      "b",
      "c",
      "d",
    ])
  })
})

describe("runRecheck (the background job's rules)", () => {
  type Opts = {
    carts?: Record<string, { id: string; completed_at?: string | null }>
    verifyState?: (c: RecheckCandidate) => string
    completeError?: string
    maxAttempts?: number
    maxChecksPerRun?: number
    maxCompletionsPerRun?: number
  }

  const verifiedData = () => ({
    verified: true,
    tx: { hash: HASH, chain: "polygon", status: "confirmed" },
    verification: { signature: "sig", verified_at: ago(MIN) },
  })
  const pendingData = (hash = HASH) => ({
    tx: null,
    verification: null,
    pending_tx: { hash, chain: "polygon", submitted_at: ago(MIN) },
  })
  const minedData = (hash = HASH) => ({
    tx: { hash, chain: "polygon", status: "pending", confirmations: 3, required: 64 },
    verification: null,
    pending_tx: null,
  })

  function setup(opts: Opts = {}) {
    const states = memoryStates()
    const sessions = new Map<string, RecheckSession>()
    const logs = { info: [] as string[], warn: [] as string[], error: [] as string[] }
    let cursor: RecheckCursor | null = null
    const verifyTx = jest.fn(async (c: RecheckCandidate) => opts.verifyState?.(c) ?? "awaiting")
    const completeCart = jest.fn(async (cartId: string) => {
      if (opts.completeError) {
        throw new Error(opts.completeError)
      }
      return `order_for_${cartId}`
    })
    const deps: RecheckDeps = {
      listStates: async (statuses, sinceIso) =>
        states.rows.filter(
          (r) =>
            statuses.includes(r.status) &&
            (!sinceIso || Date.parse(String(r.first_submitted_at)) >= Date.parse(sinceIso))
        ),
      sessionsByIds: async (ids) =>
        new Map(ids.filter((id) => sessions.has(id)).map((id) => [id, { ...sessions.get(id)! }])),
      cartsByCollection: async (ids) =>
        new Map(ids.filter((id) => opts.carts?.[id]).map((id) => [id, opts.carts![id]])),
      verifyTx,
      completeCart,
      updateState: async (id, patch) => {
        await states.ledger.updateCryptoSessionStates({ id, ...patch })
      },
      isVerified: (data) => data.verified === true,
      cursor: { get: () => cursor, set: (c) => (cursor = c) },
      logger: {
        info: (m) => logs.info.push(m),
        warn: (m) => logs.warn.push(m),
        error: (m) => logs.error.push(m),
      },
      now: NOW,
      maxAttempts: opts.maxAttempts ?? 5,
      maxChecksPerRun: opts.maxChecksPerRun,
      maxCompletionsPerRun: opts.maxCompletionsPerRun,
    }
    const add = async (
      id: string,
      status: SessionStateStatus,
      data: Record<string, unknown> | null,
      extra: Partial<SessionStateRow> = {}
    ) => {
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
    return { deps, states, sessions, logs, verifyTx, completeCart, add, cursor: () => cursor }
  }

  it("completes the cart of a verified payment and marks the row completed", async () => {
    const t = setup({ carts: { pc_ps_1: { id: "cart_1", completed_at: null } } })
    await t.add("ps_1", "verified", verifiedData())
    const summary = await runRecheck(t.deps)
    expect(t.completeCart).toHaveBeenCalledWith("cart_1")
    expect(summary.completed).toEqual(["ps_1"])
    expect(t.states.byId("ps_1")?.status).toBe("completed")
  })

  it("B1: 60 junk hashes cannot starve a verified payment; it is processed first, always", async () => {
    const carts: Record<string, { id: string }> = { pc_paid: { id: "cart_paid" } }
    const t = setup({ carts })
    // Junk awaiting rows, all OLDER than the paid one.
    for (let i = 0; i < 60; i++) {
      await t.add(`junk_${i}`, "awaiting", pendingData(hashN(i)), {
        tx_hash: hashN(i),
        first_submitted_at: ago(100 * MIN - i * 1000),
      })
      carts[`pc_junk_${i}`] = { id: `cart_junk_${i}` }
    }
    await t.add("paid", "verified", verifiedData(), { first_submitted_at: ago(MIN) })
    const summary = await runRecheck(t.deps)
    expect(t.completeCart.mock.calls[0]).toEqual(["cart_paid"])
    expect(summary.completed).toEqual(["paid"])
    // The explorer budget is still bounded.
    expect(t.verifyTx).toHaveBeenCalledTimes(50)
    expect(summary.checked).toBe(50)
  })

  it("B1: re-checks mined transfers before unmined hashes, unmined oldest first", async () => {
    const t = setup({ maxChecksPerRun: 3 })
    await t.add("new", "awaiting", pendingData(hashN(1)), { first_submitted_at: ago(MIN) })
    await t.add("old", "awaiting", pendingData(hashN(2)), { first_submitted_at: ago(60 * MIN) })
    await t.add("mid", "awaiting", pendingData(hashN(3)), { first_submitted_at: ago(30 * MIN) })
    await t.add("mined", "confirming", minedData(hashN(4)), { first_submitted_at: ago(2 * MIN) })
    await runRecheck(t.deps)
    expect(t.verifyTx.mock.calls.map(([c]) => c.payment_session_id)).toEqual(["mined", "old", "mid"])
  })

  it("B1: a fair cursor gives every awaiting hash a turn across runs", async () => {
    const t = setup({ maxChecksPerRun: 50 })
    for (let i = 0; i < 120; i++) {
      await t.add(`s_${String(i).padStart(3, "0")}`, "awaiting", pendingData(hashN(i)), {
        first_submitted_at: ago(150 * MIN - i * 1000),
      })
    }
    const seen = new Set<string>()
    for (let run = 0; run < 3; run++) {
      await runRecheck(t.deps)
    }
    for (const [c] of t.verifyTx.mock.calls) {
      seen.add(c.payment_session_id)
    }
    expect(seen.size).toBe(120)
    // Run 1 started with the oldest, run 2 resumed where run 1 stopped.
    const order = t.verifyTx.mock.calls.map(([c]) => c.payment_session_id)
    expect(order[0]).toBe("s_000")
    expect(order[50]).toBe("s_050")
    expect(order[100]).toBe("s_100")
    expect(order[120]).toBe("s_000")
  })

  it("B1: does not re-check hashes first submitted outside the 3 hour window", async () => {
    const t = setup()
    await t.add("stale", "awaiting", pendingData(), { first_submitted_at: ago(RECHECK_WINDOW_MS + MIN) })
    await t.add("fresh", "awaiting", pendingData(), { first_submitted_at: ago(MIN) })
    await runRecheck(t.deps)
    expect(t.verifyTx.mock.calls.map(([c]) => c.payment_session_id)).toEqual(["fresh"])
  })

  it("completes the cart once a re-checked payment confirms", async () => {
    const t = setup({
      carts: { pc_ps_1: { id: "cart_1" } },
      verifyState: () => "confirmed",
    })
    await t.add("ps_1", "awaiting", pendingData())
    const summary = await runRecheck(t.deps)
    expect(summary.confirmed).toEqual(["ps_1"])
    expect(t.completeCart).toHaveBeenCalledWith("cart_1")
    expect(t.states.byId("ps_1")?.status).toBe("completed")
  })

  it("settles completed carts and closes rows with nothing to check, without using the budget", async () => {
    const t = setup({
      carts: { pc_done: { id: "cart_done", completed_at: ago(MIN) }, pc_todo: { id: "cart_todo" } },
      maxChecksPerRun: 1,
    })
    await t.add("done", "awaiting", pendingData())
    await t.add("empty", "awaiting", { tx: null, pending_tx: null, verification: null })
    await t.add("todo", "awaiting", pendingData(), { first_submitted_at: ago(MIN) })
    const summary = await runRecheck(t.deps)
    expect(t.verifyTx.mock.calls.map(([c]) => c.payment_session_id)).toEqual(["todo"])
    expect(summary.checked).toBe(1)
    expect(t.states.byId("done")?.status).toBe("completed")
    expect(t.states.byId("empty")?.status).toBe("closed")
  })

  it("B3: reports a deleted session that held a payment once, and marks it orphaned", async () => {
    const t = setup()
    await t.add("gone_paid", "verified", null)
    await t.add("gone_pending", "awaiting", null)
    await t.add("reported", "awaiting", null, { orphaned_at: ago(MIN) })
    await runRecheck(t.deps)
    await runRecheck(t.deps)
    expect(t.logs.error).toHaveLength(2)
    expect(t.logs.error.find((m) => m.includes("gone_paid"))).toMatch(new RegExp(`^${STAFF_ACTION_PREFIX}`))
    expect(t.logs.error.find((m) => m.includes("gone_pending"))).toMatch(new RegExp(`^${ORPHANED_PREFIX}`))
    expect(t.logs.error.join("\n")).toContain("cart_gone_paid")
    for (const id of ["gone_paid", "gone_pending", "reported"]) {
      expect(t.states.byId(id)?.status).toBe("orphaned")
    }
    expect(t.verifyTx).not.toHaveBeenCalled()
  })

  it("counts failed completions on the state row (not the session) and retries on the next run", async () => {
    const t = setup({
      carts: { pc_ps_1: { id: "cart_1" } },
      completeError: "Item out of stock",
      maxAttempts: 3,
    })
    await t.add("ps_1", "verified", verifiedData())
    await runRecheck(t.deps)
    expect(t.states.byId("ps_1")).toMatchObject({
      status: "verified",
      completion_attempts: 1,
      last_error: "Item out of stock",
    })
    expect(t.sessions.get("ps_1")!.data).not.toHaveProperty("completion_attempts")
    expect(t.logs.warn.join("\n")).toMatch(/attempt 1 of 3/)
    expect(t.logs.error).toEqual([])
  })

  it("stops after N failed attempts, flags the row and logs for staff", async () => {
    const t = setup({
      carts: { pc_ps_1: { id: "cart_1" } },
      completeError: "Item out of stock",
      maxAttempts: 3,
    })
    await t.add("ps_1", "verified", verifiedData())
    for (let run = 0; run < 5; run++) {
      await runRecheck(t.deps)
    }
    expect(t.completeCart).toHaveBeenCalledTimes(3)
    expect(t.states.byId("ps_1")).toMatchObject({ status: "flagged", completion_attempts: 3 })
    expect(t.states.byId("ps_1")?.last_error).toContain("Item out of stock")
    expect(t.logs.error).toHaveLength(1)
    expect(t.logs.error[0]).toMatch(new RegExp(`^${STAFF_ACTION_PREFIX}`))
    expect(t.logs.error[0]).toContain("ps_1")
    expect(t.logs.error[0]).toContain("cart_1")
  })

  it("retries a completion that failed after authorizing (the payment stays usable), then flags", async () => {
    const t = setup({ carts: { pc_ps_1: { id: "cart_1" } }, maxAttempts: 2 })
    await t.add("ps_1", "verified", verifiedData())
    t.deps.completeCart = jest.fn(async () => {
      t.sessions.get("ps_1")!.status = "authorized"
      t.sessions.get("ps_1")!.authorized_at = new Date(t.deps.now).toISOString()
      throw new Error("Order creation failed")
    })
    await runRecheck(t.deps)
    expect(t.states.byId("ps_1")).toMatchObject({ status: "verified", completion_attempts: 1 })
    expect(t.logs.error).toEqual([])
    // Inside the lock TTL a completion may still be running: left alone.
    t.deps.now = NOW + MIN
    await runRecheck(t.deps)
    expect(t.deps.completeCart).toHaveBeenCalledTimes(1)
    // Still left alone just past the 2 min lock TTL (the margin covers a slow release).
    t.deps.now = NOW + COMPLETE_CART_LOCK_TTL_MS + 30_000
    await runRecheck(t.deps)
    expect(t.deps.completeCart).toHaveBeenCalledTimes(1)
    // Then retried; the second failure uses up the attempts.
    t.deps.now = NOW + AUTHORIZED_RETRY_AFTER_MS + MIN
    await runRecheck(t.deps)
    expect(t.deps.completeCart).toHaveBeenCalledTimes(2)
    expect(t.states.byId("ps_1")).toMatchObject({ status: "flagged", completion_attempts: 2 })
    expect(t.logs.error[0]).toMatch(new RegExp(`^${STAFF_ACTION_PREFIX}`))
  })

  it("completes the cart of an authorized session whose earlier completion failed", async () => {
    const t = setup({ carts: { pc_ps_1: { id: "cart_1" } } })
    await t.add("ps_1", "verified", verifiedData(), { verified_at: ago(5 * MIN) })
    t.sessions.get("ps_1")!.status = "authorized"
    t.sessions.get("ps_1")!.authorized_at = ago(MIN)
    await runRecheck(t.deps)
    expect(t.completeCart).not.toHaveBeenCalled()
    expect(t.states.byId("ps_1")?.status).toBe("verified")
    t.deps.now = NOW + AUTHORIZED_RETRY_AFTER_MS
    await runRecheck(t.deps)
    expect(t.completeCart).toHaveBeenCalledWith("cart_1")
    expect(t.states.byId("ps_1")?.status).toBe("completed")
  })
})
