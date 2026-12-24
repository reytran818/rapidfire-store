// Claude API list prices used to estimate what each COA read costs and to
// enforce AI_MONTHLY_BUDGET_USD. USD per million tokens.
//
// Source: the Claude API reference (claude-api skill, shared/models.md and
// shared/model-migration.md), read on PRICE_TABLE.as_of. Update the numbers
// AND the date together when Anthropic changes prices. The estimate is ours,
// not an invoice: the Anthropic console is the source of truth for billing.
//
// cache_write is the 5-minute TTL rate (1.25x input); the reader never asks
// for the 1-hour TTL.

export type ModelPrice = {
  input: number
  output: number
  cache_write: number
  cache_read: number
}

export const PRICE_TABLE: {
  as_of: string
  source: string
  models: Record<string, ModelPrice>
} = {
  as_of: "2026-10-11",
  source: "Claude API reference (claude-api skill: shared/models.md, shared/model-migration.md)",
  models: {
    // Default model for the COA reader.
    "claude-opus-5-5": { input: 4, output: 20, cache_write: 5, cache_read: 0.2 },
    // Server-side refusal fallback targets for Claude Opus 5.5.
    "claude-opus-5": { input: 5, output: 25, cache_write: 6.25, cache_read: 0.5 },
    "claude-opus-4-8": { input: 5, output: 25, cache_write: 6.25, cache_read: 0.5 },
    // Other options the owner can pick with AI_MODEL_COA.
    "claude-fable-5-1": { input: 10, output: 50, cache_write: 12.5, cache_read: 0.25 },
    "claude-sonnet-5-5": { input: 2, output: 10, cache_write: 2.5, cache_read: 0.2 },
    // Low-cost option (smart search can run on it, AI_MODEL_SEARCH). Added
    // 2026-10-11: $1 in / $5 out per the reference; cache write 1.25x input,
    // cache read 0.1x input.
    "claude-haiku-4-5": { input: 1, output: 5, cache_write: 1.25, cache_read: 0.1 },
  },
}

// A model missing from the table is priced at the most expensive known rates,
// so an unknown model can only over-count against the budget, never under.
export function priceFor(model: string | null | undefined): { price: ModelPrice; known: boolean } {
  const key = (model ?? "").trim()
  const exact = PRICE_TABLE.models[key]
  if (exact) {
    return { price: exact, known: true }
  }
  // Dated snapshot ids ("claude-opus-5-5-20261001") share their alias price.
  const alias = Object.keys(PRICE_TABLE.models).find((name) => key.startsWith(`${name}-`))
  if (alias) {
    return { price: PRICE_TABLE.models[alias], known: true }
  }
  const all = Object.values(PRICE_TABLE.models)
  return {
    price: {
      input: Math.max(...all.map((p) => p.input)),
      output: Math.max(...all.map((p) => p.output)),
      cache_write: Math.max(...all.map((p) => p.cache_write)),
      cache_read: Math.max(...all.map((p) => p.cache_read)),
    },
    known: false,
  }
}

export type TokenUsage = {
  model: string | null
  input_tokens: number
  output_tokens: number
  cache_creation_input_tokens: number
  cache_read_input_tokens: number
}

const PER_MILLION = 1_000_000

export function costOf(usage: TokenUsage): number {
  const { price } = priceFor(usage.model)
  const cost =
    (usage.input_tokens * price.input +
      usage.output_tokens * price.output +
      usage.cache_creation_input_tokens * price.cache_write +
      usage.cache_read_input_tokens * price.cache_read) /
    PER_MILLION
  return roundUsd(cost)
}

export function roundUsd(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000
}
