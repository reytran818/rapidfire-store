import RedisEventBusModule from "@medusajs/event-bus-redis"

// Transport-only fixture. Production grouping, release, subscriber selection and worker delivery stay real.
// The queue models BullMQ's retained job-id uniqueness; no Redis service or network connection is opened.
export function groupedEventBus(logger: any) {
  const staging = new Map<string, string[]>()
  const jobs = new Map<string, any>()
  const delivered: unknown[] = []
  let seq = 0
  let failRelease = false
  let bus: any
  const connection = {
    pipeline: () => {
      const operations: Array<() => void> = []
      const pipeline = {
        rpush: (key: string, ...values: string[]) => {
          operations.push(() => staging.set(key, [...(staging.get(key) ?? []), ...values]))
          return pipeline
        },
        expire: () => pipeline,
        del: (key: string) => {
          operations.push(() => { staging.delete(key) })
          return pipeline
        },
        exec: async () => {
          operations.forEach((operation) => operation())
          return []
        },
      }
      return pipeline
    },
    lrange: async (key: string) => [...(staging.get(key) ?? [])],
    unlink: async (key: string) => staging.delete(key),
    enqueue: async (events: any[]) => {
      if (failRelease) {
        failRelease = false
        throw new Error("queue unavailable")
      }
      for (const event of events) {
        const key = event.opts.jobId ?? `unkeyed-${++seq}`
        if (jobs.has(key)) continue
        const job = { ...event, attemptsMade: 0, updateData: async () => undefined }
        jobs.set(key, job)
        delivered.push(event.data.data)
        await bus.worker_(job)
        if (event.opts.removeOnComplete) jobs.delete(key)
      }
      return []
    },
  }
  bus = new RedisEventBusModule.service({ logger, eventBusRedisConnection: connection } as never, {}, { worker_mode: "server" } as never)
  return { bus, delivered, jobs, failNextRelease: () => { failRelease = true } }
}
