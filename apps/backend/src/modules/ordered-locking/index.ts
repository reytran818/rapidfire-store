import type { ModuleProviderExports } from "@medusajs/framework/types"
import { ModuleProvider, Modules } from "@medusajs/framework/utils"
import redisLocking from "@medusajs/medusa/locking-redis"

// Medusa's Redis lock asks for all the keys of one `execute` AT ONCE. Two callers that each got one of the two keys then
// wait for each other until their time is up, and the key each one did get is never handed back: it stays locked for the
// whole lease. A shopper's cart request needs two keys, so three reads of one cart at the same moment left 21 of 40 carts
// unusable for 15 minutes (2026-12-25, DECISIONS.md). Here the keys are taken one after the other, always in the same
// order, and handed back when a later one cannot be had. Everything else is Medusa's own provider.

type Acquire = {
  acquire_(keys: string | string[], args?: { ownerId?: string; expire?: number; awaitQueue?: boolean }, token?: { cancelled: boolean }): Promise<void>
  release(keys: string | string[], args?: { ownerId?: string }): Promise<boolean>
}
const { services, loaders } = redisLocking as ModuleProviderExports
const RedisLockingProvider = services[0] as unknown as new (...args: any[]) => Acquire

export class OrderedLockingProvider extends RedisLockingProvider {
  async acquire_(...[keys, args, token]: Parameters<Acquire["acquire_"]>): Promise<void> {
    const held: string[] = []
    try {
      for (const key of [...new Set([keys].flat())].sort()) {
        await super.acquire_(key, args, token)
        held.push(key)
      }
    } catch (error) {
      // Only `execute` waits in the queue, with an owner id of its own: these keys are this call's and nobody else's.
      if (args?.awaitQueue && held.length) await this.release(held, { ownerId: args.ownerId })
      throw error
    }
  }
}

export default ModuleProvider(Modules.LOCKING, { services: [OrderedLockingProvider], loaders })
