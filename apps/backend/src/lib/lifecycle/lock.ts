import { Modules } from "@medusajs/framework/utils"
import type { ILockingModule } from "@medusajs/framework/types"
import type { ResolverContainer } from "../email/send"

/**
 * Runs `fn` unless another process is already running the same job (production has two PM2 processes, each with
 * its own scheduler; the Redis locking module makes the key shared). Waits at most a second for the lock and then
 * skips, returning false. Callers can set the renewable lease in seconds and observe ownership loss through the signal.
 * Errors thrown by `fn` itself are re-thrown. Without a locking module `fn` just runs.
 */
export async function runExclusive(
  container: ResolverContainer,
  key: string,
  fn: (signal?: AbortSignal) => Promise<void>,
  options: { expire?: number } = {}
): Promise<boolean> {
  let locking: ILockingModule
  try {
    locking = container.resolve(Modules.LOCKING) as ILockingModule
  } catch {
    await fn()
    return true
  }
  let ran = false
  let failure: unknown
  try {
    await locking.execute(
      key,
      async (signal) => {
        ran = true
        try {
          signal?.throwIfAborted()
          await fn(signal)
        } catch (error) {
          failure = error
        }
      },
      { timeout: 1, ...options }
    )
  } catch (error) {
    if (!ran) {
      return false
    }
    throw error
  }
  if (failure) {
    throw failure
  }
  return true
}
