// End-to-end (in memory) checks of the submit pipeline used by the
// submit-tx route and the background job: rate limit -> verify (fake
// explorer) -> reserve (ledger) -> attach (session + state row).
import { ERC20_TRANSFER_TOPIC, getToken } from "../lib/chains"
import { loadCryptoConfig } from "../lib/config"
import { clearPriceCache } from "../lib/pricing"
import { RecheckSession, runRecheck } from "../lib/recheck"
import { buildQuote, hasValidVerification } from "../lib/session"
import {
  MAX_HASHES_PER_CART,
  MAX_HASHES_PER_SESSION,
  recordSubmittedHash,
} from "../lib/state"
import { memorySlots, memoryStates, memoryUsedTx } from "../testing/memory-ledgers"
import { CONTESTED_MESSAGE, runAttachCryptoTx } from "../workflows/steps/attach-crypto-tx"
import type { LoadedCryptoSession } from "../workflows/steps/load-crypto-session"
import { runReserveCryptoTx } from "../workflows/steps/reserve-crypto-tx"
import { runVerifyCryptoTx } from "../workflows/steps/verify-crypto-tx"

const WALLET = "0x1111111111111111111111111111111111111111"
const SENDER = "0x2222222222222222222222222222222222222222"
const SECRET = "unit-test-secret"
const HASH = "0x" + "ab".repeat(32)
const MIN = 60_000
const T0 = Date.parse("2026-10-11T12:00:00Z")
const usdc = getToken("polygon", "usdc")!

const ENV_KEYS = ["JWT_SECRET", "ETHERSCAN_API_KEY", "CRYPTO_WALLET_POLYGON", "CRYPTO_LATE_PAYMENT_GRACE_MINUTES"]
const savedEnv: Record<string, string | undefined> = {}
beforeEach(() => {
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key]
  }
  process.env.JWT_SECRET = SECRET
  process.env.ETHERSCAN_API_KEY = "k"
  process.env.CRYPTO_WALLET_POLYGON = WALLET
  delete process.env.CRYPTO_LATE_PAYMENT_GRACE_MINUTES
  clearPriceCache()
})
afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
})

const pad = (addr: string) => "0x" + addr.replace("0x", "").toLowerCase().padStart(64, "0")
const hex = (n: number | bigint) => "0x" + BigInt(n).toString(16)

/** A tiny shop: sessions, the three ledgers, a chain with one transaction, and the job. */
function shop() {
  const sessions = new Map<string, LoadedCryptoSession>()
  const slots = memorySlots()
  const states = memoryStates()
  const used = memoryUsedTx((id) => sessions.has(id))
  const saves: string[] = []
  const completed: string[] = []
  let now = T0
  /** The one transaction (HASH): null while in the mempool. */
  let mined: { amount: string; at: number } | null = null

  const fetchFn = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input))
    const action = url.searchParams.get("action")
    const receipt = mined
      ? {
          status: "0x1",
          blockNumber: hex(100),
          logs: [
            {
              address: usdc.contract,
              topics: [ERC20_TRANSFER_TOPIC, pad(SENDER), pad(WALLET)],
              data: hex(BigInt(mined.amount)),
            },
          ],
        }
      : null
    const result =
      action === "eth_getTransactionReceipt"
        ? receipt
        : action === "eth_getBlockByNumber"
          ? { timestamp: hex(Math.floor((mined?.at ?? now) / 1000)) }
          : action === "eth_blockNumber"
            ? hex(1000)
            : null
    return new Response(JSON.stringify({ result }), { status: 200 })
  }) as unknown as typeof fetch

  async function open(id: string, totalUsd: string) {
    const quote = await buildQuote({
      config: loadCryptoConfig(process.env),
      chain: "polygon",
      token: "usdc",
      totalUsd,
      sessionId: id,
      collectionId: `pc_${id}`,
      slots: slots.ledger,
      now: () => T0,
    })
    sessions.set(id, {
      id,
      provider_id: "pp_crypto_default",
      payment_collection_id: `pc_${id}`,
      amount: totalUsd,
      currency_code: "usd",
      data: quote,
    })
    return quote
  }

  /** What submitCryptoTxWorkflow does, step by step. */
  async function submit(id: string, hash = HASH) {
    const stored = sessions.get(id)!
    const session: LoadedCryptoSession = JSON.parse(JSON.stringify(stored))
    const check = await recordSubmittedHash(states.ledger, {
      sessionId: id,
      collectionId: session.payment_collection_id ?? null,
      cartId: `cart_${id}`,
      hash,
    })
    if (!check.allowed) {
      return { state: "too_many_hashes" as const, data: session.data }
    }
    const verification = await runVerifyCryptoTx(
      { session, chain: "polygon", tx_hash: hash },
      { fetchFn, now }
    )
    const { result: reservation } = await runReserveCryptoTx({ session, verification }, used.deps)
    const { result } = await runAttachCryptoTx(
      { session, verification, reservation },
      {
        state: states.ledger,
        signingSecret: SECRET,
        now,
        saveSessionData: async (data) => {
          stored.data = data
          saves.push(id)
        },
      }
    )
    return result
  }

  /** One run of the background job against this shop. */
  function job() {
    return runRecheck({
      listStates: async (statuses, sinceIso) =>
        states.rows.filter(
          (r) =>
            statuses.includes(r.status) &&
            (!sinceIso || Date.parse(String(r.first_submitted_at)) >= Date.parse(sinceIso))
        ),
      sessionsByIds: async (ids) =>
        new Map(
          ids
            .filter((id) => sessions.has(id))
            .map((id) => {
              const s = sessions.get(id)!
              const view: RecheckSession = {
                id,
                payment_collection_id: s.payment_collection_id,
                data: s.data as unknown as Record<string, unknown>,
              }
              return [id, view]
            })
        ),
      cartsByCollection: async (ids) =>
        new Map(ids.map((pc) => [pc, { id: pc.replace(/^pc_/, "cart_"), completed_at: null }])),
      verifyTx: async (c) => (await submit(c.payment_session_id, c.tx_hash)).state,
      completeCart: async (cartId) => {
        completed.push(cartId)
        return `order_${cartId}`
      },
      updateState: async (id, patch) => {
        await states.ledger.updateCryptoSessionStates({ id, ...patch })
      },
      isVerified: (data) => hasValidVerification(data, SECRET),
      logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
      now,
      maxAttempts: 5,
    })
  }

  return {
    sessions,
    states,
    used,
    saves,
    completed,
    open,
    submit,
    job,
    mine: (amount: string, at = now) => {
      mined = { amount, at }
    },
    at: (time: number) => {
      now = time
    },
  }
}

describe("B2: mempool front-running", () => {
  async function frontRun() {
    const s = shop()
    await s.open("attacker", "5")
    const victim = await s.open("victim", "10")
    s.at(T0 + 2 * MIN)
    // The attacker copies the victim's hash from the mempool and submits it first.
    expect(await s.submit("attacker")).toMatchObject({ state: "awaiting" })
    expect(s.used.rows[0]).toMatchObject({ payment_session_id: "attacker", received_amount: null })
    return { s, victim }
  }

  it("answers the victim with a neutral 'awaiting' (not a 409) and keeps the hash on their session", async () => {
    const { s } = await frontRun()
    const out = await s.submit("victim")
    expect(out.state).toBe("awaiting")
    expect(out).toMatchObject({ message: CONTESTED_MESSAGE })
    expect(s.sessions.get("victim")!.data.pending_tx).toMatchObject({ hash: HASH, chain: "polygon" })
    expect(s.states.byId("victim")).toMatchObject({ status: "awaiting", tx_hash: HASH })
    // Still reserved for the attacker until someone sees it mined.
    expect(s.used.rows[0].payment_session_id).toBe("attacker")
  })

  it("gives the victim the payment once mined, while they are still on the page", async () => {
    const { s, victim } = await frontRun()
    await s.submit("victim")
    s.mine(victim.amount, T0 + 4 * MIN)
    s.at(T0 + 6 * MIN)
    // The attacker's claim is refused by the exact amount and stops being tracked.
    expect(await s.submit("attacker")).toMatchObject({ state: "rejected", code: "amount_mismatch" })
    expect(s.sessions.get("attacker")!.data.pending_tx).toBeNull()
    expect(s.states.byId("attacker")?.status).toBe("closed")

    const out = await s.submit("victim")
    expect(out.state).toBe("confirmed")
    expect(s.used.rows).toHaveLength(1)
    expect(s.used.rows[0]).toMatchObject({ payment_session_id: "victim", received_amount: victim.amount })
    expect(
      hasValidVerification(s.sessions.get("victim")!.data as unknown as Record<string, unknown>, SECRET)
    ).toBe(true)
  })

  it("gives the victim the order when they left and the background job does it", async () => {
    const { s, victim } = await frontRun()
    await s.submit("victim")
    // Victim closes the tab. The transaction is mined with the victim's exact amount.
    s.mine(victim.amount, T0 + 4 * MIN)
    s.at(T0 + 6 * MIN)
    await s.job()
    expect(s.completed).toEqual(["cart_victim"])
    expect(s.states.byId("victim")?.status).toBe("completed")
    expect(s.states.byId("attacker")?.status).toBe("closed")
    expect(s.used.rows[0].payment_session_id).toBe("victim")
    // Nothing left to do on the next run.
    await s.job()
    expect(s.completed).toEqual(["cart_victim"])
  })

  it("never lets an unmined reservation block the session the mined transfer matches exactly", async () => {
    const { s, victim } = await frontRun()
    // The victim only submits after it is mined.
    s.mine(victim.amount, T0 + 4 * MIN)
    s.at(T0 + 6 * MIN)
    expect(await s.submit("victim")).toMatchObject({ state: "confirmed" })
    expect(s.used.rows[0].payment_session_id).toBe("victim")
  })

  it("does not write to the session or the state row when an unmined hash is re-checked", async () => {
    const s = shop()
    await s.open("ps_1", "10")
    await s.submit("ps_1")
    const saves = s.saves.length
    const writes = s.states.writes.length
    s.at(T0 + 4 * MIN)
    expect(await s.submit("ps_1")).toMatchObject({ state: "awaiting" })
    await s.job()
    expect(s.saves.length).toBe(saves)
    expect(s.states.writes.length).toBe(writes)
  })
})

describe("B1: distinct-hash rate limit", () => {
  const hashN = (n: number) => "0x" + n.toString(16).padStart(64, "0")

  it(`allows ${MAX_HASHES_PER_SESSION} distinct hashes per session; re-submitting one is free`, async () => {
    const s = shop()
    await s.open("ps_1", "10")
    for (let i = 1; i <= MAX_HASHES_PER_SESSION; i++) {
      expect((await s.submit("ps_1", hashN(i))).state).toBe("awaiting")
    }
    expect((await s.submit("ps_1", hashN(99))).state).toBe("too_many_hashes")
    expect((await s.submit("ps_1", hashN(1))).state).toBe("awaiting")
  })

  it(`allows ${MAX_HASHES_PER_CART} distinct hashes per cart across its sessions`, async () => {
    const states = memoryStates()
    const submit = (session: string, n: number) =>
      recordSubmittedHash(states.ledger, { sessionId: session, collectionId: "pc_1", cartId: "cart_1", hash: hashN(n) })
    let n = 0
    for (const session of ["a", "b"]) {
      for (let i = 0; i < 3 && n < MAX_HASHES_PER_CART; i++) {
        expect((await submit(session, ++n)).allowed).toBe(true)
      }
    }
    expect(await submit("c", 99)).toEqual({ allowed: false, reason: "cart_limit" })
    // A hash the cart already submitted is not new for the cart.
    expect((await submit("c", 1)).allowed).toBe(true)
  })
})
