import Anthropic from "@anthropic-ai/sdk"
import { MedusaError } from "@medusajs/framework/utils"

// Shared Claude client for the store's smart features (COA reader, smart
// search, listing assistant, and later the budtender and staff copilot). Every feature is dormant
// until an Anthropic credential is configured, and every model is set per
// feature from env so the owner can trade cost for capability without a code
// change. Default model: Claude Opus 5.5 (the current default model); the
// owner may switch a feature to e.g. claude-haiku-4-5 for lower cost/latency.

export type AiFeature = "coa" | "search" | "assistant" | "copilot" | "listing" | "feelings"

const DEFAULT_MODEL = "claude-opus-5-5"

const MODEL_ENV: Record<AiFeature, string> = {
  coa: "AI_MODEL_COA",
  search: "AI_MODEL_SEARCH",
  assistant: "AI_MODEL_ASSISTANT",
  copilot: "AI_MODEL_COPILOT",
  listing: "AI_MODEL_LISTING",
  feelings: "AI_MODEL_LISTING",
}

// Per-call limits for the long, billed calls (COA reader and listing
// assistant). Every call gets an explicit per-attempt timeout, a retry count
// and a hard deadline (an abort signal covering every attempt and the
// backoff between them, including a server's retry-after), so the worst-case
// wall time of a call is known. The budgets' "stale running row" window
// (STALE_RUNNING_MS in coa/budget.ts) is derived from these deadlines, so a
// reservation is never released while its call can still be running.
export type AiCallKind = "coa" | "listing_extract" | "listing_write" | "listing_scan" | "feelings"

export type AiCallPolicy = { timeout_ms: number; max_retries: number; deadline_ms: number }

const MINUTE = 60 * 1000

function policy(timeoutMinutes: number, maxRetries: number): AiCallPolicy {
  const timeout_ms = timeoutMinutes * MINUTE
  // Every attempt at its full timeout, plus 30 s for the backoff between them.
  return { timeout_ms, max_retries: maxRetries, deadline_ms: timeout_ms * (maxRetries + 1) + 30 * 1000 }
}

export const AI_CALL_POLICY: Record<AiCallKind, AiCallPolicy> = {
  // One certificate, up to 20k output tokens.
  coa: policy(6, 1),
  feelings: { timeout_ms: 25_000, max_retries: 1, deadline_ms: 80_000 },
  // Photos of one product, up to 16k output tokens.
  listing_extract: policy(5, 1),
  // Text only, up to 8k output tokens.
  listing_write: policy(3, 1),
  // Up to 40 small photos, up to 16k output tokens.
  listing_scan: policy(5, 1),
}

/** Longest a run of these calls (in sequence) can take, retries included. */
export function worstCaseMs(kinds: AiCallKind[]): number {
  return kinds.reduce((sum, kind) => sum + AI_CALL_POLICY[kind].deadline_ms, 0)
}

/** SDK request options for one call: timeout, retries and the hard deadline. */
export function aiRequestOptions(
  kind: AiCallKind,
  signal?: AbortSignal
): { timeout: number; maxRetries: number; signal: AbortSignal } {
  const p = AI_CALL_POLICY[kind]
  const deadline = AbortSignal.timeout(p.deadline_ms)
  return { timeout: p.timeout_ms, maxRetries: p.max_retries, signal: signal ? AbortSignal.any([signal, deadline]) : deadline }
}

let client: Anthropic | null = null

/** True when a credential is configured and AI features are not switched off. */
export function isAiEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.AI_FEATURES === "off") {
    return false
  }
  return Boolean(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN)
}

/** The model for a feature: AI_MODEL_<FEATURE> if set, else Claude Opus 5.5. */
export function aiModel(feature: AiFeature, env: NodeJS.ProcessEnv = process.env): string {
  return env[MODEL_ENV[feature]]?.trim() || DEFAULT_MODEL
}

/** Lazily constructed SDK client. Throws if AI is not enabled. */
export function getAnthropic(): Anthropic {
  if (!isAiEnabled()) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "AI features are not configured (set ANTHROPIC_API_KEY)"
    )
  }
  if (!client) {
    // Defaults for callers that pass no options of their own (the buying
    // brief). The COA reader and listing assistant pass aiRequestOptions().
    client = new Anthropic({ maxRetries: 2, timeout: 5 * MINUTE })
  }
  return client
}

/** For tests: inject a fake client. */
export function setAnthropicForTesting(fake: Anthropic | null): void {
  client = fake
}
