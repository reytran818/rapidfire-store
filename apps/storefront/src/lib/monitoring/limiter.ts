// Tiny fixed-window limiter for the two beacon routes (in process memory: two workers = two counters). Pure and unit
// tested. A caller with no usable address shares the "unknown" bucket, so a flood without an IP is still capped.

export class WindowLimiter {
  private readonly hits = new Map<string, { start: number; count: number }>()

  constructor(
    private readonly windowMs: number,
    private readonly max: number,
    private readonly maxKeys = 5000
  ) {}

  /** True when the call is allowed. */
  allow(key: string | null | undefined, now = Date.now()): boolean {
    const k = key || "unknown"
    const entry = this.hits.get(k)
    if (!entry || now - entry.start >= this.windowMs) {
      if (this.hits.size >= this.maxKeys) this.prune(now)
      this.hits.set(k, { start: now, count: 1 })
      return true
    }
    if (entry.count >= this.max) return false
    entry.count++
    return true
  }

  private prune(now: number) {
    this.hits.forEach((v, k) => {
      if (now - v.start >= this.windowMs) this.hits.delete(k)
    })
    if (this.hits.size >= this.maxKeys) this.hits.clear()
  }
}
