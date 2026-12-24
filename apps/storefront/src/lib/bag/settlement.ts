import type { HttpTypes } from "@medusajs/types"

type Settlement = {
  revision: number
  active: number
  unresolved: boolean
  cart: HttpTypes.StoreCart | null | undefined
}

/**
 * A write queued for a cart that was replaced before the write could start. It was never sent: the caller's work is
 * dropped without a toast or an announcement.
 */
export class CartWriteCancelled extends Error {}

/** How long a reconciliation read may stay unanswered before a retry may start another read of the same revision. */
const READ_PATIENCE_MS = 15_000
/** Longest a writer or refresh caller waits for reconciliation before it is released with the revision unresolved. */
const CALLER_WAIT_MS = 15_000

/**
 * One queue for all cart writers. Only an uncached read after the last writer can settle it.
 *
 * Reads are single-flight per revision: a retry tick while a read of the same revision is still in flight waits for
 * that read instead of starting another. A read unanswered past `patienceMs` lets a retry start one more read of the
 * same revision (a lost response must not block retries forever), but it never makes the first read obsolete: every
 * read of the current revision was started after the last writer finished, so the FIRST of them to answer settles the
 * revision and later answers of that revision are ignored. Reads slower than the patience therefore still settle.
 *
 * Callers (`mutate`, `refresh`) wait for THEIR revision to settle, not for the one read they happened to start: a
 * replacement read that settles the revision releases them even when their own read never answers. A failed read
 * releases every caller waiting on that revision (their own read, or a replacement of it, proved nothing: the bag
 * keeps the totals unresolved and retries). No caller waits longer than `waitMs`: a hung read with no retry still
 * releases its caller, the revision stays unresolved, and the first later answer of that revision still settles it.
 *
 * `mutate(action, { onResult })` hands the action's own answer to `onResult` as soon as the action resolves, inside
 * the writer queue and BEFORE reconciliation is awaited, so a caller can act on a definite refusal at once (the bag
 * rolls the shown quantity back) while the money stays unresolved until a real read lands.
 */
export function createCartSettlement(
  read: () => Promise<HttpTypes.StoreCart | null>,
  {
    now = () => Date.now(),
    patienceMs = READ_PATIENCE_MS,
    waitMs = CALLER_WAIT_MS,
  }: { now?: () => number; patienceMs?: number; waitMs?: number } = {}
) {
  const initial: Settlement = { revision: 0, active: 0, unresolved: false, cart: undefined }
  let state = initial
  let inflight: { revision: number; startedAt: number; done: Promise<void> } | null = null
  let queue: Promise<unknown> = Promise.resolve()
  /** The revision whose first read answer has been published; later answers of it are ignored. */
  let answered = -1
  /** Advanced by reset() (a cart replacement): a write started before it belongs to the old cart and is ignored. */
  let epoch = 0
  const listeners = new Set<() => void>()
  /** The revision whose latest read failed (cleared when another read of it starts): releases its waiting callers. */
  let failed = -1
  const publish = (next: Settlement) => {
    state = next
    listeners.forEach((listener) => listener())
  }
  /** Resolves once `revision` is settled, superseded by a newer revision or failed, or after `waitMs`. */
  const settledFor = (revision: number) =>
    new Promise<void>((resolve) => {
      const check = (force?: boolean) => {
        if (force || state.revision !== revision || !state.unresolved || failed === revision) {
          listeners.delete(check)
          clearTimeout(timer)
          resolve()
        }
      }
      const timer = setTimeout(check, waitMs, true)
      listeners.add(check)
      check()
    })
  const startRead = (revision: number) => {
    const entry: { revision: number; startedAt: number; done: Promise<void> } = { revision, startedAt: now(), done: Promise.resolve() }
    // Registered before the read starts, so even a read that fails at once clears its own entry.
    inflight = entry
    if (failed === revision) failed = -1
    entry.done = (async () => {
      try {
        const cart = await read()
        // The first answer of the current revision wins; a newer writer or an earlier answer makes it obsolete.
        if (state.revision === revision && state.active === 0 && answered !== revision) {
          answered = revision
          publish({ ...state, cart, unresolved: false })
        }
      } catch {
        // A failed read proves nothing. Keep money and counts unresolved, and release whoever waits on this revision.
        failed = revision
        listeners.forEach((listener) => listener())
      } finally {
        if (inflight === entry) inflight = null
      }
    })()
    return entry.done
  }
  const reconcile = async () => {
    if (state.active > 0) return
    const revision = state.revision
    const joined = inflight && inflight.revision === revision && now() - inflight.startedAt < patienceMs
    const done = joined ? inflight!.done : startRead(revision)
    // Release on this read's own outcome, as soon as any read of the revision settles it or fails, or after waitMs.
    return state.unresolved ? Promise.race([done, settledFor(revision)]) : done
  }
  const mutate = async <T>(action: () => Promise<T>, options?: { onResult?: (value: T) => void }): Promise<T> => {
    const started = epoch
    publish({ ...state, revision: state.revision + 1, active: state.active + 1, unresolved: true })
    const request = queue.then(async () => {
      // Checked BEFORE the action runs: a write queued for a cart that was replaced while it waited is never sent (the
      // server action resolves its target from the current cookie, so it would land in the new cart).
      if (started !== epoch) throw new CartWriteCancelled()
      const value = await action()
      // The caller learns the action's own answer now, before the reconciliation read below is awaited. A write of a
      // replaced cart (reset since it started) has no current caller: its answer is not delivered.
      try {
        if (started === epoch) options?.onResult?.(value)
      } catch {
        // A failing listener must never turn a known answer into a lost one.
      }
      return value
    })
    // Release the writer queue independently of reconciliation reads.
    queue = request.catch(() => undefined)
    try {
      return await request
    } finally {
      // After a reset the counts belong to the new cart: an old write's finish changes nothing and starts no read.
      if (started === epoch) {
        publish({ ...state, active: state.active - 1 })
        if (state.active === 0) await reconcile()
      }
    }
  }
  return {
    mutate,
    reconcile,
    refresh: async () => {
      publish({ ...state, revision: state.revision + 1, unresolved: true })
      await reconcile()
    },
    getSnapshot: () => state,
    getServerSnapshot: () => initial,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    /**
     * A confirmed cart replacement: forget the old cart's reads, writes and answers. Writes still in flight finish on
     * their own and are ignored (see `epoch`); writes queued behind them are never started (their callers get
     * `CartWriteCancelled`); new writes do not wait behind either.
     */
    reset: () => {
      epoch += 1
      inflight = null
      queue = Promise.resolve()
      publish({ ...initial, revision: state.revision + 1 })
    },
  }
}
