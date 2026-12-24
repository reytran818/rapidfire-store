import {
  CaptureCandidate,
  CaptureDeps,
  captureVerifiedPayment,
  isCaptureDue,
  isLockTimeout,
  sweepVerifiedCryptoCaptures,
} from "../lib/capture"
import { signVerification } from "../lib/signature"

// A verified crypto payment: the data the provider stores on the payment, with a
// verification signed by the same secret the server uses.
const SECRET = "capture-test-secret"

function verifiedData(): Record<string, unknown> {
  const claim = {
    session_id: "ps_1",
    chain: "ethereum",
    token: "USDC",
    address: "0xwallet",
    amount: "54980000",
    tx_hash: "0xhash",
  }
  return {
    session_id: "ps_1",
    chain: "ethereum",
    token: "USDC",
    address: "0xwallet",
    amount: "54980000",
    tx: { hash: "0xhash", status: "confirmed" },
    verification: { signature: signVerification(SECRET, claim), verified_at: "2026-10-01T00:00:00Z" },
  }
}

function candidate(extra: Partial<CaptureCandidate> = {}): CaptureCandidate {
  return {
    id: "pay_1",
    provider_id: "pp_crypto_default",
    amount: "54.98",
    captured_at: null,
    canceled_at: null,
    data: verifiedData(),
    order_id: "order_1",
    order_status: "pending",
    ...extra,
  }
}

/** A fake payment module: captures mark captured_at, the lock serialises callers like the locking module. */
function fakeDeps(payments: CaptureCandidate[], options: { failCapturesFor?: number } = {}) {
  const store = new Map(payments.map((p) => [p.id, { ...p }]))
  let chain: Promise<unknown> = Promise.resolve()
  let failures = options.failCapturesFor ?? 0
  const capture = jest.fn(async (id: string) => {
    if (failures > 0) {
      failures--
      throw new Error("provider unavailable")
    }
    const row = store.get(id)!
    store.set(id, { ...row, captured_at: "2026-10-01T01:00:00Z" })
  })
  const alertFailure = jest.fn(async () => undefined)
  const deps: CaptureDeps = {
    secret: SECRET,
    lock: async <T>(_key: string, fn: () => Promise<T>) => {
      const run = chain.then(fn, fn)
      chain = run.catch(() => undefined)
      return run
    },
    listCandidates: async ({ orderId, limit }) =>
      [...store.values()].filter((p) => !p.captured_at && !p.canceled_at && (!orderId || p.order_id === orderId)).slice(0, limit),
    load: async (id) => store.get(id) ?? null,
    capture,
    alertFailure,
    log: () => undefined,
  }
  return { deps, capture, alertFailure, store }
}

describe("isCaptureDue", () => {
  it("is due for a verified, uncaptured crypto payment on an open order", () => {
    expect(isCaptureDue(candidate(), SECRET)).toBe(true)
  })

  it("is not due without a server-signed verification", () => {
    expect(isCaptureDue(candidate({ data: { ...verifiedData(), verification: { signature: "a".repeat(64) } } }), SECRET)).toBe(
      false
    )
    expect(isCaptureDue(candidate(), undefined)).toBe(false)
  })

  it("is not due once captured, canceled, on another provider, on a canceled order or for zero", () => {
    expect(isCaptureDue(candidate({ captured_at: "2026-10-01T01:00:00Z" }), SECRET)).toBe(false)
    expect(isCaptureDue(candidate({ canceled_at: "2026-10-01T01:00:00Z" }), SECRET)).toBe(false)
    expect(isCaptureDue(candidate({ provider_id: "pp_cashapp_default" }), SECRET)).toBe(false)
    expect(isCaptureDue(candidate({ order_status: "canceled" }), SECRET)).toBe(false)
    expect(isCaptureDue(candidate({ amount: "0" }), SECRET)).toBe(false)
  })
})

describe("captureVerifiedPayment", () => {
  it("captures once when five callers race for the same payment", async () => {
    const { deps, capture } = fakeDeps([candidate()])
    const outcomes = await Promise.all(Array.from({ length: 5 }, () => captureVerifiedPayment(deps, "pay_1")))
    expect(capture).toHaveBeenCalledTimes(1)
    expect(outcomes.filter((o) => o === "captured")).toHaveLength(1)
    expect(outcomes.filter((o) => o === "already_captured")).toHaveLength(4)
  })

  it("does not capture a payment that is not due", async () => {
    const { deps, capture } = fakeDeps([candidate({ data: {} })])
    await expect(captureVerifiedPayment(deps, "pay_1")).resolves.toBe("not_due")
    expect(capture).not.toHaveBeenCalled()
  })
})

describe("sweepVerifiedCryptoCaptures", () => {
  it("dry run counts due payments and captures nothing", async () => {
    const { deps, capture } = fakeDeps([
      candidate({ id: "pay_due" }),
      candidate({ id: "pay_unverified", data: {} }),
    ])
    const summary = await sweepVerifiedCryptoCaptures(deps, { dryRun: true, limit: 50 })
    expect(summary).toMatchObject({ dry_run: true, candidates: 2, due: 1, captured: 0, failed: 0 })
    expect(capture).not.toHaveBeenCalled()
  })

  it("retries a failed capture on the next run and alerts once per attempt without cancelling", async () => {
    const { deps, capture, alertFailure, store } = fakeDeps([candidate()], { failCapturesFor: 1 })

    const first = await sweepVerifiedCryptoCaptures(deps, { limit: 50 })
    expect(first).toMatchObject({ captured: 0, failed: 1 })
    expect(alertFailure).toHaveBeenCalledTimes(1)
    expect(store.get("pay_1")!.canceled_at).toBeNull()

    const second = await sweepVerifiedCryptoCaptures(deps, { limit: 50 })
    expect(second).toMatchObject({ captured: 1, failed: 0 })
    expect(capture).toHaveBeenCalledTimes(2)
    expect(store.get("pay_1")!.captured_at).toBeTruthy()
  })

  it("only sweeps the requested order when one is given", async () => {
    const { deps, capture } = fakeDeps([candidate({ id: "pay_a", order_id: "order_a" }), candidate({ id: "pay_b", order_id: "order_b" })])
    await sweepVerifiedCryptoCaptures(deps, { orderId: "order_b", limit: 50 })
    expect(capture).toHaveBeenCalledTimes(1)
    expect(capture).toHaveBeenCalledWith("pay_b")
  })

  it("does nothing when crypto is not configured", async () => {
    const { deps, capture } = fakeDeps([candidate()])
    const summary = await sweepVerifiedCryptoCaptures({ ...deps, secret: undefined }, { limit: 50 })
    expect(summary.candidates).toBe(0)
    expect(capture).not.toHaveBeenCalled()
  })
})

describe("lock timeout", () => {
  const timeout = () => new Error("Timed-out acquiring lock.")

  it("recognises the locking module's timeout and nothing else", () => {
    expect(isLockTimeout(timeout())).toBe(true)
    expect(isLockTimeout(new Error("provider unavailable"))).toBe(false)
    expect(isLockTimeout("Timed-out acquiring lock.")).toBe(false)
  })

  it("reports locked, not a failure, when another process holds the lock the whole wait", async () => {
    const { deps, capture, alertFailure } = fakeDeps([candidate()])
    deps.lock = async () => {
      throw timeout()
    }
    await expect(captureVerifiedPayment(deps, "pay_1")).resolves.toBe("locked")
    expect(capture).not.toHaveBeenCalled()
    expect(alertFailure).not.toHaveBeenCalled()
  })

  it("counts it as locked in the sweep: no failure, no staff alert, retried next run", async () => {
    const { deps, alertFailure, store } = fakeDeps([candidate()])
    const realLock = deps.lock
    let contended = true
    deps.lock = async (key, fn) => {
      if (contended) throw timeout()
      return realLock(key, fn)
    }
    const first = await sweepVerifiedCryptoCaptures(deps, { limit: 50 })
    expect(first).toMatchObject({ locked: 1, failed: 0, captured: 0 })
    expect(alertFailure).not.toHaveBeenCalled()
    contended = false
    const second = await sweepVerifiedCryptoCaptures(deps, { limit: 50 })
    expect(second).toMatchObject({ locked: 0, failed: 0, captured: 1 })
    expect(store.get("pay_1")!.captured_at).toBeTruthy()
  })

  it("counts a wait-out on the order payment lock inside the capture lock as locked, never alerted", async () => {
    const { deps, alertFailure, store } = fakeDeps([candidate()])
    const realCapture = deps.capture
    let orderLockBusy = true
    // The real capture takes order-payment:<order id> after crypto-capture:<payment id> is held.
    deps.capture = async (id) => {
      if (orderLockBusy) throw timeout()
      return realCapture(id)
    }
    const first = await sweepVerifiedCryptoCaptures(deps, { limit: 50 })
    expect(first).toMatchObject({ locked: 1, failed: 0, captured: 0 })
    expect(alertFailure).not.toHaveBeenCalled()
    orderLockBusy = false
    const second = await sweepVerifiedCryptoCaptures(deps, { limit: 50 })
    expect(second).toMatchObject({ locked: 0, failed: 0, captured: 1 })
    expect(store.get("pay_1")!.captured_at).toBeTruthy()
  })

  it("still alerts for a real capture failure that is not a lock timeout", async () => {
    const { deps, alertFailure } = fakeDeps([candidate()])
    deps.capture = async () => {
      throw new Error("provider unavailable")
    }
    const summary = await sweepVerifiedCryptoCaptures(deps, { limit: 50 })
    expect(summary).toMatchObject({ failed: 1, locked: 0 })
    expect(alertFailure).toHaveBeenCalledTimes(1)
  })
})
