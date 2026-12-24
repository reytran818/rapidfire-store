// Cache of model-parsed queries, keyed by the normalised query plus the
// catalog vocabulary version and the model, so a new brand or a model switch
// never serves an old parse. 24 hours.

import { createHash } from "crypto"
import type { AiParse } from "./ai-parse"
import type { KeyValueStore } from "./store"

export const PARSE_TTL_SEC = 24 * 60 * 60

export function parseCacheKey(normalizedQuery: string, vocabVersion: string, model: string): string {
  return `parse:v1:${createHash("sha1").update(`${model}|${vocabVersion}|${normalizedQuery}`).digest("hex")}`
}

export async function getCachedParse(store: KeyValueStore, key: string): Promise<AiParse | null> {
  try {
    const raw = await store.get(key)
    if (!raw) {
      return null
    }
    const parsed = JSON.parse(raw) as AiParse
    return parsed && typeof parsed === "object" && parsed.filters ? parsed : null
  } catch {
    return null
  }
}

export async function setCachedParse(store: KeyValueStore, key: string, parse: AiParse): Promise<void> {
  try {
    await store.set(key, JSON.stringify(parse), PARSE_TTL_SEC)
  } catch {
    // a cache failure must never fail a search
  }
}
