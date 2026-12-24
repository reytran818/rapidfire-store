import { Queue, Worker } from "bullmq"
import type { RedisOptions } from "ioredis"
import { createBatcher, type CatalogEvent } from "./batch"

export const REVALIDATION_QUEUE = "storefrontRevalidationQueue"
const QUEUE_NAME = "storefront-revalidation"

function connectionFor(url: string): RedisOptions {
  const parsed = new URL(url)
  if (!["redis:", "rediss:"].includes(parsed.protocol)) throw new Error("Invalid revalidation Redis URL")
  return {
    host: parsed.hostname,
    port: Number(parsed.port || 6379),
    username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
    password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
    db: Number(parsed.pathname.slice(1) || 0),
    ...(parsed.protocol === "rediss:" ? { tls: {} } : {}),
  }
}

export type DeliveryQueue = ReturnType<typeof createDeliveryQueue>
type Options = { name?: string; delayMs?: number; retryMs?: number }

/** Redis persists jobs before the commerce subscriber returns. Only this queue waits on HTTP. */
export function createDeliveryQueue(url: string, options: Options = {}) {
  const name = options.name ?? QUEUE_NAME
  const connection = connectionFor(url)
  const queue = new Queue<CatalogEvent>(name, {
    connection: { ...connection, maxRetriesPerRequest: 1, enableOfflineQueue: false, connectTimeout: 2000 },
    defaultJobOptions: {
      attempts: 4,
      backoff: { type: "exponential", delay: options.retryMs ?? 1000 },
      removeOnComplete: true,
      // Exhausted jobs remain inspectable, bounded by age and count.
      removeOnFail: { age: 7 * 24 * 60 * 60, count: 1000 },
    },
  })
  // Connection failures reject enqueue/ready; never expose Redis connection details in logs.
  queue.on("error", () => undefined)
  const workers: Worker[] = []
  return {
    ready: () => queue.waitUntilReady(),
    async enqueue(events: CatalogEvent[]) {
      await queue.waitUntilReady()
      await queue.addBulk(events.map((data) => ({ name: "invalidate", data })))
    },
    async start(send: (events: CatalogEvent[]) => Promise<void>, warn: (message: string) => void) {
      // 50 delivery slots allow separate commerce events to enter the same bounded batch.
      // BullMQ owns retry/backoff and stalled-job recovery across both backend processes.
      const batch = createBatcher(send, { delayMs: options.delayMs ?? 1000, batchSize: 50, attempts: 1 })
      const worker = new Worker<CatalogEvent>(name, (job) => batch(job.data), {
        connection: { ...connection, maxRetriesPerRequest: null },
        concurrency: 50,
      })
      worker.on("error", () => warn("[catalog-revalidation] worker unavailable"))
      worker.on("failed", () => warn("[catalog-revalidation] delivery failed"))
      workers.push(worker)
      await worker.waitUntilReady()
      return worker
    },
    async close() {
      await Promise.all(workers.map((worker) => worker.close()))
      await queue.close()
    },
  }
}
