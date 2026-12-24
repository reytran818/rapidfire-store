// Small key-value store for the parsed-query cache:
// Redis when REDIS_URL is set, otherwise (or while Redis is unreachable) an
// in-memory LRU. Redis errors never reach callers; they fall back to memory.

export interface KeyValueStore {
  get(key: string): Promise<string | null>
  set(key: string, value: string, ttlSec: number): Promise<void>
}

type Entry = { value: string; expiresAt: number }

export class MemoryStore implements KeyValueStore {
  private entries = new Map<string, Entry>()

  constructor(
    private readonly maxEntries = 2000,
    private readonly now: () => number = Date.now
  ) {}

  async get(key: string): Promise<string | null> {
    const entry = this.entries.get(key)
    if (!entry) {
      return null
    }
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key)
      return null
    }
    // refresh recency
    this.entries.delete(key)
    this.entries.set(key, entry)
    return entry.value
  }

  async set(key: string, value: string, ttlSec: number): Promise<void> {
    this.entries.delete(key)
    this.entries.set(key, { value, expiresAt: this.now() + ttlSec * 1000 })
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
  }

  size(): number {
    return this.entries.size
  }
}

type RedisLike = {
  get(key: string): Promise<string | null>
  set(key: string, value: string, mode: "EX", ttl: number): Promise<unknown>
  on(event: string, listener: (...args: unknown[]) => void): unknown
}

const REDIS_BACKOFF_MS = 30_000
const KEY_PREFIX = "smartsearch:"

/** Redis with a memory fallback. The client is created on first use. */
export class RedisBackedStore implements KeyValueStore {
  private client: RedisLike | null = null
  private connecting: Promise<RedisLike | null> | null = null
  private downUntil = 0
  private readonly fallback = new MemoryStore()

  constructor(
    private readonly url: string,
    private readonly createClient?: (url: string) => Promise<RedisLike>
  ) {}

  private async redis(): Promise<RedisLike | null> {
    if (Date.now() < this.downUntil) {
      return null
    }
    if (this.client) {
      return this.client
    }
    this.connecting ??= (async () => {
      try {
        const client = this.createClient ? await this.createClient(this.url) : await defaultClient(this.url)
        client.on("error", () => {
          this.downUntil = Date.now() + REDIS_BACKOFF_MS
        })
        this.client = client
        return client
      } catch {
        this.downUntil = Date.now() + REDIS_BACKOFF_MS
        return null
      } finally {
        this.connecting = null
      }
    })()
    return this.connecting
  }

  private async guarded<T>(run: (r: RedisLike) => Promise<T>, fallback: () => Promise<T>): Promise<T> {
    const r = await this.redis()
    if (!r) {
      return fallback()
    }
    try {
      return await run(r)
    } catch {
      this.downUntil = Date.now() + REDIS_BACKOFF_MS
      return fallback()
    }
  }

  get(key: string): Promise<string | null> {
    return this.guarded(
      (r) => r.get(KEY_PREFIX + key),
      () => this.fallback.get(key)
    )
  }

  async set(key: string, value: string, ttlSec: number): Promise<void> {
    await this.guarded(
      async (r) => {
        await r.set(KEY_PREFIX + key, value, "EX", ttlSec)
      },
      () => this.fallback.set(key, value, ttlSec)
    )
  }
}

async function defaultClient(url: string): Promise<RedisLike> {
  // ioredis ships with @medusajs/event-bus-redis, which this project uses when REDIS_URL is set.
  const mod = (await import("ioredis")) as unknown as { default?: new (...args: any[]) => RedisLike } & (new (...args: any[]) => RedisLike)
  const Redis = mod.default ?? mod
  return new Redis(url, {
    lazyConnect: false,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: 500,
    commandTimeout: 150,
  })
}

let shared: KeyValueStore | null = null

export function getSharedStore(env: NodeJS.ProcessEnv = process.env): KeyValueStore {
  if (!shared) {
    shared = env.REDIS_URL ? new RedisBackedStore(env.REDIS_URL) : new MemoryStore()
  }
  return shared
}

