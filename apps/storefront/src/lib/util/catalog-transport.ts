/**
 * A transport bound for public catalog reads that holds even when Next drops the abort signal.
 *
 * Next 15.5's patched fetch removes `signal` from the request when it re-fetches a stale data-cache entry
 * (`next/dist/server/lib/patch-fetch.js`, `doOriginalFetch(isStale)`: "don't pass through signal when revalidating"),
 * so an AbortSignal alone cannot end that backend request. Every other init field is passed through, including
 * Node's `dispatcher`, and it is not part of the data-cache key. This module hands out ONE process-wide undici Agent
 * with header and body timeouts, so the socket itself gives up after the catalog read limit.
 *
 * Node does not export undici's Agent class; the Agent behind its global dispatcher is reused for its constructor.
 * Only a plain `Agent` is copied: a global ProxyAgent or a custom dispatcher would be bypassed by a plain Agent, so in
 * that case (and outside Node, e.g. the edge runtime) no dispatcher is passed and only the awaited-read deadline in
 * lib/config.ts bounds the render.
 */

const GLOBAL_DISPATCHER = Symbol.for("undici.globalDispatcher.1")

type DispatcherCtor = new (options: { headersTimeout: number; bodyTimeout: number }) => object

let agent: object | null | undefined
let warming: Promise<void> | null = null

function globalDispatcherCtor(): DispatcherCtor | null {
  const current = (globalThis as Record<symbol, unknown>)[GLOBAL_DISPATCHER] as { constructor?: unknown } | undefined
  const ctor = current?.constructor
  return typeof ctor === "function" && ctor.name === "Agent" ? (ctor as DispatcherCtor) : null
}

/** Node creates its global dispatcher on the first fetch; a data: URL fetch creates it without a network call. */
async function warmGlobalDispatcher(): Promise<void> {
  if (globalDispatcherCtor() || typeof process === "undefined" || !process.versions?.node) return
  const original = (globalThis.fetch as unknown as { _nextOriginalFetch?: typeof fetch })._nextOriginalFetch ?? globalThis.fetch
  warming ??= original("data:,").then(
    () => undefined,
    () => undefined
  )
  await warming
}

/**
 * The bounded dispatcher, or undefined when none can be built here. `timeoutMs` applies to waiting for the response
 * headers and to every pause between body chunks.
 */
export async function catalogDispatcher(timeoutMs: number): Promise<object | undefined> {
  if (agent !== undefined) return agent ?? undefined
  await warmGlobalDispatcher()
  const Ctor = globalDispatcherCtor()
  if (!Ctor) {
    agent = null
    return undefined
  }
  try {
    agent = new Ctor({ headersTimeout: timeoutMs, bodyTimeout: timeoutMs })
  } catch {
    agent = null
  }
  return agent ?? undefined
}

/** Tests only. */
export function resetCatalogDispatcher(): void {
  agent = undefined
  warming = null
}
