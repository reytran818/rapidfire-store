import Anthropic, { AnthropicError } from "@anthropic-ai/sdk"
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod"
import { aiRequestOptions } from "../client"
import type { CoaMediaType } from "./file-type"
import { costOf, roundUsd, type TokenUsage } from "./pricing"
import { COA_PROMPT_VERSION, COA_SYSTEM_PROMPT, COA_USER_INSTRUCTION } from "./prompt"
import { CoaOutputSchema, type CoaOutput } from "./schema"

// One Claude call per certificate. Only the COA file and fixed instructions
// are sent: no product, customer or staff data.
//
// Request shape (Claude Opus 5.5, per the Claude API reference):
// - structured output via output_config.format (zodOutputFormat) so the reply
//   is schema-valid JSON;
// - adaptive thinking at effort "medium" (thinking cannot be disabled on
//   Opus 5.5; effort is the cost/latency control);
// - the stable system prompt carries cache_control, so a batch of COAs read
//   within 5 minutes pays the cache-read rate for it;
// - server-side refusal fallback (`fallbacks: "default"` + beta header
//   server-side-fallback-2026-07-01): a classifier false positive is retried
//   on Anthropic's recommended model inside the same call instead of failing.
//
// `messages.create` (not `.parse`) is used on purpose: `.parse` throws before
// returning when the JSON is cut off (max_tokens) or partial (refusal), which
// would lose the token usage the budget needs. The same SDK parser is applied
// here after stop_reason has been checked.

export const COA_MAX_TOKENS = 20000
export const COA_EFFORT = "medium" as const
export const FALLBACK_BETA = "server-side-fallback-2026-07-01"

// Models whose request surface (adaptive thinking, effort, server-side
// fallback "default") is documented in the reference. Any other model set
// through AI_MODEL_COA is called without those options.
const MODERN_MODELS = ["claude-opus-5-5", "claude-opus-5", "claude-fable-5-1"]

export function usesModernRequest(model: string): boolean {
  return MODERN_MODELS.some((name) => model === name || model.startsWith(`${name}-`))
}

export type CoaFile = {
  data: Buffer
  media_type: CoaMediaType
  kind: "pdf" | "image"
}

export type UsageSummary = {
  input_tokens: number
  output_tokens: number
  cache_creation_input_tokens: number
  cache_read_input_tokens: number
  cost_usd: number
  // Raw usage (including usage.iterations) for the audit log.
  raw: unknown
}

export type ExtractFailureCode =
  | "refusal"
  | "max_tokens"
  | "context_window"
  | "invalid_output"
  | "unexpected_stop"
  | "auth"
  | "rate_limited"
  | "overloaded"
  | "bad_request"
  | "connection"
  | "timeout"
  | "api_error"

export type ExtractSuccess = {
  ok: true
  output: CoaOutput
  usage: UsageSummary
  served_model: string | null
  fallback_used: boolean
  request_id: string | null
  stop_reason: string | null
  prompt_version: string
}

export type ExtractFailure = {
  ok: false
  code: ExtractFailureCode
  message: string
  // Null when no response came back (nothing billed).
  usage: UsageSummary | null
  served_model: string | null
  refusal_category: string | null
  request_id: string | null
  stop_reason: string | null
  prompt_version: string
}

export type ExtractResult = ExtractSuccess | ExtractFailure

type BetaMessage = Anthropic.Beta.Messages.BetaMessage

const outputFormat = zodOutputFormat(CoaOutputSchema)

export function buildCoaRequest(model: string, file: CoaFile) {
  const data = file.data.toString("base64")
  const fileBlock =
    file.kind === "pdf"
      ? ({
          type: "document",
          source: { type: "base64", media_type: "application/pdf", data },
        } as const)
      : ({
          type: "image",
          source: {
            type: "base64",
            media_type: file.media_type as "image/png" | "image/jpeg" | "image/webp" | "image/gif",
            data,
          },
        } as const)

  const base = {
    model,
    max_tokens: COA_MAX_TOKENS,
    system: [
      {
        type: "text" as const,
        text: COA_SYSTEM_PROMPT,
        cache_control: { type: "ephemeral" as const },
      },
    ],
    messages: [
      {
        role: "user" as const,
        content: [fileBlock, { type: "text" as const, text: COA_USER_INSTRUCTION }],
      },
    ],
  }
  if (!usesModernRequest(model)) {
    return { ...base, output_config: { format: outputFormat } }
  }
  return {
    ...base,
    thinking: { type: "adaptive" as const },
    output_config: { effort: COA_EFFORT, format: outputFormat },
    betas: [FALLBACK_BETA],
    fallbacks: "default" as const,
  }
}

type IterationLike = {
  type?: string
  model?: string | null
  input_tokens?: number | null
  output_tokens?: number | null
  cache_creation_input_tokens?: number | null
  cache_read_input_tokens?: number | null
}

const n = (value: number | null | undefined) => (typeof value === "number" && Number.isFinite(value) ? value : 0)

// usage.iterations is the per-attempt source of truth when present (a refusal
// fallback bills the declined attempt and the fallback model separately, each
// at its own model's price); otherwise the top-level usage is the whole call.
export function summariseUsage(message: BetaMessage, requestedModel: string): UsageSummary {
  const usage = message.usage as unknown as IterationLike & { iterations?: IterationLike[] | null }
  const iterations = Array.isArray(usage?.iterations) ? usage.iterations : []
  const parts: TokenUsage[] = iterations.length
    ? iterations.map((it) => ({
        model: it.model ?? requestedModel,
        input_tokens: n(it.input_tokens),
        output_tokens: n(it.output_tokens),
        cache_creation_input_tokens: n(it.cache_creation_input_tokens),
        cache_read_input_tokens: n(it.cache_read_input_tokens),
      }))
    : [
        {
          model: message.model ?? requestedModel,
          input_tokens: n(usage?.input_tokens),
          output_tokens: n(usage?.output_tokens),
          cache_creation_input_tokens: n(usage?.cache_creation_input_tokens),
          cache_read_input_tokens: n(usage?.cache_read_input_tokens),
        },
      ]
  return {
    input_tokens: parts.reduce((s, p) => s + p.input_tokens, 0),
    output_tokens: parts.reduce((s, p) => s + p.output_tokens, 0),
    cache_creation_input_tokens: parts.reduce((s, p) => s + p.cache_creation_input_tokens, 0),
    cache_read_input_tokens: parts.reduce((s, p) => s + p.cache_read_input_tokens, 0),
    cost_usd: roundUsd(parts.reduce((s, p) => s + costOf(p), 0)),
    raw: message.usage,
  }
}

function fallbackUsed(message: BetaMessage): boolean {
  const iterations = (message.usage as unknown as { iterations?: IterationLike[] | null })?.iterations
  return Array.isArray(iterations) && iterations.some((it) => it.type === "fallback_message")
}

// The answer is the text after the last fallback switch point (non-streaming
// responses already omit a declined partial, so normally there is one text
// block). Thinking blocks are skipped.
function answerText(message: BetaMessage): string | null {
  let start = 0
  message.content.forEach((block, index) => {
    if ((block as { type: string }).type === "fallback") {
      start = index + 1
    }
  })
  const texts = message.content
    .slice(start)
    .filter((block): block is Anthropic.Beta.Messages.BetaTextBlock => block.type === "text")
    .map((block) => block.text)
  return texts.length ? texts.join("") : null
}

function requestIdOf(value: unknown): string | null {
  const id = (value as { _request_id?: string | null } | null)?._request_id
  return typeof id === "string" ? id : null
}

function failure(
  code: ExtractFailureCode,
  message: string,
  extra: Partial<Omit<ExtractFailure, "ok" | "code" | "message">> = {}
): ExtractFailure {
  return {
    ok: false,
    code,
    message,
    usage: null,
    served_model: null,
    refusal_category: null,
    request_id: null,
    stop_reason: null,
    prompt_version: COA_PROMPT_VERSION,
    ...extra,
  }
}

/**
 * A timeout or a dropped connection gives no usage back, but the request may
 * have reached the API and been billed. Callers record the worst-case
 * reservation as the cost of such a call instead of $0.
 */
export function mayHaveBeenBilled(code: ExtractFailureCode): boolean {
  return code === "timeout" || code === "connection"
}

// Typed SDK errors only (no message matching). Anything that is not an SDK
// error is a bug and is rethrown.
export function classifyApiError(error: unknown): ExtractFailure {
  const requestId =
    error instanceof Anthropic.APIError ? ((error as { requestID?: string | null }).requestID ?? null) : null
  const extra = { request_id: requestId }
  // Per-attempt timeout, or the call's hard deadline (aiRequestOptions) fired.
  if (error instanceof Anthropic.APIConnectionTimeoutError || error instanceof Anthropic.APIUserAbortError) {
    return failure("timeout", "The model did not answer in time. Try again in a few minutes.", extra)
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return failure("connection", "Could not reach the Anthropic API. Try again in a minute.", extra)
  }
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    return failure("auth", "The Anthropic API key was rejected. Check ANTHROPIC_API_KEY.", extra)
  }
  if (error instanceof Anthropic.RateLimitError) {
    return failure("rate_limited", "The Anthropic API is rate limiting this account. Try again in a few minutes.", extra)
  }
  if (error instanceof Anthropic.BadRequestError || error instanceof Anthropic.UnprocessableEntityError) {
    return failure(
      "bad_request",
      "The certificate could not be sent to the model (the file may be damaged, password protected or have too many pages).",
      extra
    )
  }
  if (error instanceof Anthropic.InternalServerError) {
    return failure("overloaded", "The Anthropic API is busy or had an error. Try again in a few minutes.", extra)
  }
  if (error instanceof Anthropic.APIError) {
    return failure("api_error", `The Anthropic API returned an error (${error.status ?? "unknown"}).`, extra)
  }
  throw error
}

export type ExtractClient = Pick<Anthropic, "beta">

export async function extractCoa(input: {
  client: ExtractClient
  model: string
  file: CoaFile
  signal?: AbortSignal
}): Promise<ExtractResult> {
  const params = buildCoaRequest(input.model, input.file)

  let message: BetaMessage
  try {
    message = (await input.client.beta.messages.create(
      params as Anthropic.Beta.Messages.MessageCreateParamsNonStreaming,
      aiRequestOptions("coa", input.signal)
    )) as BetaMessage
  } catch (error) {
    return classifyApiError(error)
  }

  const usage = summariseUsage(message, input.model)
  const common = {
    usage,
    served_model: message.model ?? null,
    request_id: requestIdOf(message),
    stop_reason: message.stop_reason ?? null,
  }

  // Branch on stop_reason before touching content.
  if (message.stop_reason === "refusal") {
    // With fallbacks on, a refusal here means every model in the chain declined.
    return failure(
      "refusal",
      "The model declined to read this document. Enter the values by hand.",
      { ...common, refusal_category: message.stop_details?.category ?? null }
    )
  }
  if (message.stop_reason === "max_tokens") {
    return failure(
      "max_tokens",
      "The certificate produced more output than allowed and was cut off. Upload only the certificate pages for this product.",
      common
    )
  }
  if (message.stop_reason === "model_context_window_exceeded") {
    return failure("context_window", "The document is too large for the model. Upload only the certificate pages.", common)
  }
  if (message.stop_reason !== "end_turn" && message.stop_reason !== "stop_sequence") {
    return failure("unexpected_stop", `The model stopped unexpectedly (${message.stop_reason}).`, common)
  }

  const text = answerText(message)
  if (text === null) {
    return failure("invalid_output", "The model returned no answer.", common)
  }
  let output: CoaOutput
  try {
    output = outputFormat.parse(text)
  } catch (error) {
    if (error instanceof AnthropicError) {
      return failure("invalid_output", "The model's answer did not match the expected format.", common)
    }
    throw error
  }

  return {
    ok: true,
    output,
    ...common,
    fallback_used: fallbackUsed(message),
    prompt_version: COA_PROMPT_VERSION,
  }
}
