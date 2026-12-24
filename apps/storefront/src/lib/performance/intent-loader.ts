/** Share prefetch, hover and render imports; a failed prefetch must remain retryable. */
export function createIntentLoader<T>(importer: () => Promise<T>) {
  let pending: Promise<T> | undefined
  const load = () => {
    if (!pending) {
      pending = importer().catch((error: unknown) => {
        pending = undefined
        throw error
      })
    }
    return pending
  }
  return {
    load,
    warm: () => { void load().catch(() => {}) },
  }
}
