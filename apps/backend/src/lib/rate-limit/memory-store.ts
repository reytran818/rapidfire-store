import type { RateLimitStore, TakeResult } from "./store"

type Entry = { expiresAt: number; value: string | number | Map<string, number> }

/** Local development fallback. Mutations finish synchronously before any promise yields. */
export class MemoryRateLimitStore implements RateLimitStore {
  private readonly entries = new Map<string, Entry>()
  constructor(private readonly maxKeys = 20_000, private readonly capacityPolicy: "evict" | "deny" = "evict") {}

  private read(key: string, now: number): Entry | undefined {
    const entry = this.entries.get(key)
    if (entry && entry.expiresAt <= now) {
      this.entries.delete(key)
      return undefined
    }
    return entry
  }

  private write(key: string, entry: Entry) {
    this.entries.delete(key)
    this.entries.set(key, entry)
    while (this.entries.size > this.maxKeys) {
      this.entries.delete(this.entries.keys().next().value as string)
    }
  }

  async take(key: string, windowMs: number, max: number, weight: number, now = Date.now()): Promise<TakeResult> {
    const existing = this.read(key, now)
    if (!existing && this.capacityPolicy === "deny" && this.entries.size >= this.maxKeys) {
      // Reclaim only expired counters. Active paid-call budgets must never be evicted.
      for (const [id, entry] of this.entries) {
        if (entry.expiresAt <= now) this.entries.delete(id)
      }
      if (this.entries.size >= this.maxKeys) {
        return { allowed: false, count: 0, retryAfterMs: windowMs }
      }
    }
    const entry = existing ?? { expiresAt: now + windowMs, value: 0 }
    const count = Number(entry.value)
    const allowed = count + weight <= max
    if (allowed) entry.value = count + weight
    this.write(key, entry)
    return { allowed, count: Number(entry.value), retryAfterMs: allowed ? 0 : entry.expiresAt - now }
  }

  async get(key: string, now = Date.now()): Promise<string | null> {
    return (this.read(key, now)?.value as string | undefined) ?? null
  }

  async set(key: string, value: string, ttlMs: number, now = Date.now()): Promise<void> {
    this.write(key, { expiresAt: now + ttlMs, value })
  }

  async members(key: string, windowMs: number, now = Date.now()): Promise<string[]> {
    const entry = this.read(key, now)
    if (!entry) return []
    const members = entry.value as Map<string, number>
    for (const [member, at] of members) {
      if (now - at > windowMs) members.delete(member)
    }
    return [...members.keys()]
  }

  async record(key: string, member: string, windowMs: number, now = Date.now()): Promise<void> {
    const members = (this.read(key, now)?.value as Map<string, number> | undefined) ?? new Map<string, number>()
    for (const [id, at] of members) {
      if (now - at > windowMs) members.delete(id)
    }
    members.set(member, now)
    this.write(key, { expiresAt: now + windowMs + 1, value: members })
  }
}
