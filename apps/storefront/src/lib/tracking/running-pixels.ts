import type { TrackingConfig } from "./types"

// Which pixel ids may run. Kept out of config.ts, which is server-only, because the engine (browser) imports it too.

/**
 * The pixel ids that may run. A pixel id alone is never consent to run: GA4, Meta, TikTok and Clarity are
 * all null unless TRACKING_ENABLED=true. The engine, the privacy page and the CSP all follow this rule.
 */
export function runningPixels(config: TrackingConfig): Pick<TrackingConfig, "ga4" | "meta" | "tiktok" | "clarity"> {
  if (config.enabled) return { ga4: config.ga4, meta: config.meta, tiktok: config.tiktok, clarity: config.clarity }
  return { ga4: null, meta: null, tiktok: null, clarity: null }
}
