/** A part that is here already. It hands the part on at once, where a promise does so only after the current step. */
type Here<T> = { then: <R>(take: (part: T) => R) => Here<R> }
const here = <T>(part: T): Here<T> => ({ then: (take) => here(take(part)) })

/** Share prefetch, hover and render imports; a failed prefetch must remain retryable. */
export function createIntentLoader<T>(importer: () => Promise<T>) {
  let pending: Promise<T> | undefined
  let loaded: T | undefined
  const load = () => {
    if (!pending) {
      pending = importer().then((part) => (loaded = part), (error: unknown) => {
        pending = undefined
        throw error
      })
    }
    return pending
  }
  return {
    load,
    warm: () => { void load().catch(() => {}) },
    /**
     * Like `load`, for the `dynamic()` of an overlay: what is here already is drawn right away, within the tap that opens it.
     * `dynamic()` asks for a promise but only calls `then` on it, hence the `as typeof x.load` there.
     */
    draw: () => (loaded ? here(loaded) : load()),
  }
}
