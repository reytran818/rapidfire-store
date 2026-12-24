export type CatalogEvent = { name: string; id: string }
type Pending = { event: CatalogEvent; resolve(): void; reject(error: Error): void }
type Options = { delayMs?: number; batchSize?: number; attempts?: number; retryMs?: number }

/** Per-process bounded debounce; callers wait until their whole batch is delivered. */
export function createBatcher(send: (events: CatalogEvent[]) => Promise<void>, options: Options = {}) {
  const { delayMs = 1000, batchSize = 50, attempts = 4, retryMs = 1000 } = options
  let pending: Pending[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  let running = false
  const schedule = () => {
    if (timer || running || !pending.length) return
    timer = setTimeout(() => { timer = undefined; void flush() }, delayMs)
  }
  const flush = async () => {
    running = true
    const waiting = pending
    pending = []
    const groups = new Map<string, Pending[]>()
    for (const item of waiting) {
      const key = `${item.event.name}:${item.event.id}`
      groups.set(key, [...(groups.get(key) ?? []), item])
    }
    const unique = Array.from(groups.values())
    for (let offset = 0; offset < unique.length; offset += batchSize) {
      const batch = unique.slice(offset, offset + batchSize)
      let delivered = false
      for (let attempt = 0; attempt < attempts; attempt++) {
        try {
          await send(batch.map((items) => items[0].event))
          delivered = true
          break
        } catch {
          if (attempt + 1 < attempts) await new Promise((resolve) => setTimeout(resolve, retryMs * 2 ** attempt))
        }
      }
      for (const item of batch.flat()) {
        if (delivered) item.resolve()
        else item.reject(new Error("Catalog revalidation delivery failed"))
      }
    }
    running = false
    schedule()
  }
  return (event: CatalogEvent): Promise<void> => new Promise((resolve, reject) => {
    pending.push({ event, resolve, reject })
    schedule()
  })
}
