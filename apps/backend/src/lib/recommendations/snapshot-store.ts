import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { SNAPSHOT_MAX_AGE_MS, SNAPSHOT_REVALIDATE_MS } from "./config"
import { RECOMMENDATIONS_MODULE } from "../../modules/recommendations/constants"
import { buildSnapshotFromStore } from "./sources"
import type { Snapshot } from "./types"

/**
 * Where the precomputed snapshot lives.
 *
 * - In memory per process: every request is answered from this copy (no query
 *   for catalog, popularity or co-occurrence).
 * - In one row of the small `recommendation_snapshot` table, so the 30 minute
 *   job (which may run in a different process than the HTTP workers, or
 *   in another PM2 instance) can publish it to all of them and it survives a
 *   restart. Each process re-checks the row's `built_at` at most once a minute
 *   and only downloads the payload when it changed.
 *
 * The recommendations module owns the table and its migration. All persistence
 * goes through its service, with no request-time schema creation.
 * Persistence failures never break a request: the process keeps its memory
 * copy and rebuilds on demand.
 */

type Logger = { warn(message: string): void; info(message: string): void }
type Scope = { resolve<T = unknown>(key: string): T }

export type SnapshotPersistence = {
  readBuiltAt(): Promise<string | null>
  read(): Promise<Snapshot | null>
  write(snapshot: Snapshot): Promise<void>
}

const ROW_ID = "current"

type SnapshotService = {
  listRecommendationSnapshots(
    filter: { id: string },
    config: { take: number; select: string[] }
  ): Promise<Array<{ built_at?: string | Date; payload?: unknown }>>
  writeSnapshot(snapshot: Snapshot): Promise<void>
}

export function modulePersistence(service: SnapshotService): SnapshotPersistence {
  return {
    async readBuiltAt() {
      const rows = await service.listRecommendationSnapshots({ id: ROW_ID }, { take: 1, select: ["built_at"] })
      const value = rows[0]?.built_at
      return value ? new Date(value as string | Date).toISOString() : null
    },
    async read() {
      const rows = await service.listRecommendationSnapshots({ id: ROW_ID }, { take: 1, select: ["payload"] })
      const payload = rows[0]?.payload
      if (!payload) return null
      const snapshot = (typeof payload === "string" ? JSON.parse(payload) : payload) as Snapshot
      return snapshot?.version === 2 ? snapshot : null
    },
    async write(snapshot) {
      await service.writeSnapshot(snapshot)
    },
  }
}

type Memory = {
  snapshot: Snapshot | null
  checkedAt: number
  building: Promise<Snapshot> | null
}

const memory: Memory = { snapshot: null, checkedAt: 0, building: null }

/** Test hook. */
export function resetSnapshotMemory() {
  memory.snapshot = null
  memory.checkedAt = 0
  memory.building = null
}

/** Test hook: install a snapshot as if it had just been loaded. */
export function primeSnapshotMemory(snapshot: Snapshot, now = Date.now()) {
  memory.snapshot = snapshot
  memory.checkedAt = now
}

function persistenceFor(scope: Scope): SnapshotPersistence {
  return modulePersistence(scope.resolve<SnapshotService>(RECOMMENDATIONS_MODULE))
}

function loggerFor(scope: Scope): Logger | null {
  try {
    return scope.resolve<Logger>(ContainerRegistrationKeys.LOGGER)
  } catch {
    return null
  }
}

/**
 * Builds a snapshot from the store, publishes it to memory and the table.
 * Concurrent callers in one process share a single build.
 */
export function rebuildSnapshot(
  scope: Scope,
  deps: { persistence?: SnapshotPersistence; build?: () => Promise<Snapshot> } = {}
): Promise<Snapshot> {
  if (memory.building) return memory.building
  const run = async () => {
    const build =
      deps.build ??
      (() => buildSnapshotFromStore(scope))
    const snapshot = await build()
    memory.snapshot = snapshot
    memory.checkedAt = Date.now()
    try {
      await (deps.persistence ?? persistenceFor(scope)).write(snapshot)
    } catch (error) {
      loggerFor(scope)?.warn(`[recommendations] could not store snapshot: ${(error as Error).message}`)
    }
    return snapshot
  }
  const promise = run().finally(() => {
    memory.building = null
  })
  memory.building = promise
  return promise
}

/**
 * The snapshot every endpoint reads. Normally returns the in-memory copy
 * without any I/O. At most once a minute it peeks at the stored row and
 * adopts a newer one. With nothing in memory or stored it builds one (the
 * first request after a cold start); a snapshot older than the max age is
 * rebuilt in the background while the old one is served.
 */
export async function getSnapshot(
  scope: Scope,
  deps: { persistence?: SnapshotPersistence; build?: () => Promise<Snapshot>; now?: () => number } = {}
): Promise<Snapshot> {
  const now = (deps.now ?? Date.now)()
  const current = memory.snapshot

  if (current && now - memory.checkedAt < SNAPSHOT_REVALIDATE_MS) {
    return current
  }

  let persistence: SnapshotPersistence | null = null
  try {
    persistence = deps.persistence ?? persistenceFor(scope)
    const storedAt = await persistence.readBuiltAt()
    if (storedAt && (!current || Date.parse(storedAt) > Date.parse(current.built_at))) {
      const stored = await persistence.read()
      if (stored) {
        memory.snapshot = stored
      }
    }
  } catch (error) {
    loggerFor(scope)?.warn(`[recommendations] could not read stored snapshot: ${(error as Error).message}`)
  }
  memory.checkedAt = now

  if (!memory.snapshot) {
    return rebuildSnapshot(scope, deps)
  }
  if (now - Date.parse(memory.snapshot.built_at) > SNAPSHOT_MAX_AGE_MS && !memory.building) {
    rebuildSnapshot(scope, deps).catch((error) =>
      loggerFor(scope)?.warn(`[recommendations] background rebuild failed: ${(error as Error).message}`)
    )
  }
  return memory.snapshot
}
