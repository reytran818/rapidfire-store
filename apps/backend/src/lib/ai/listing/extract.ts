import Anthropic, { AnthropicError } from "@anthropic-ai/sdk"
import { aiRequestOptions, type AiCallKind } from "../client"
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod"
import type { ZodType } from "@medusajs/framework/zod"
import {
  classifyApiError,
  FALLBACK_BETA,
  summariseUsage,
  usesModernRequest,
  type ExtractFailureCode,
  type UsageSummary,
} from "../coa/extract"
import { roundUsd } from "../coa/pricing"
import {
  EXTRACT_SYSTEM_PROMPT,
  EXTRACT_USER_INSTRUCTION,
  LISTING_PROMPT_VERSION,
  SCAN_SYSTEM_PROMPT,
  SCAN_USER_INSTRUCTION,
  WRITE_SYSTEM_PROMPT,
} from "./prompt"
import {
  ListingCopySchema,
  ListingExtractionSchema,
  PhotoScanSchema,
  type ListingCopy,
  type ListingExtraction,
  type PhotoScan,
} from "./schema"

// The listing assistant's Claude calls. Same request shape as the COA reader
// (src/lib/ai/coa/extract.ts), per the Claude API reference:
// - structured output via output_config.format (zodOutputFormat);
// - adaptive thinking with output_config.effort (Opus 5.5 cannot disable
//   thinking; effort is the cost/latency control);
// - the stable system prompt carries cache_control;
// - server-side refusal fallback (`fallbacks: "default"` + beta
//   server-side-fallback-2026-07-01);
// - images as base64 image blocks before the text instruction.
// `messages.create` is used instead of `.parse` so a cut-off or refused
// answer still returns its token usage for the budget; stop_reason is checked
// first, then the same SDK parser runs.
//
// Only photos (re-encoded, metadata stripped) and fixed instructions are sent
// to the extraction and scan calls. The writer call gets the product facts as
// JSON (catalog vocabulary and what was read from the label): no customer,
// order or staff data, ever.

export const EXTRACT_MAX_TOKENS = 16000
export const WRITE_MAX_TOKENS = 8000
export const SCAN_MAX_TOKENS = 16000
export const EXTRACT_EFFORT = "medium" as const
export const WRITE_EFFORT = "low" as const
export const SCAN_EFFORT = "low" as const

export type ApiImage = {
  data: Buffer
  media_type: "image/jpeg" | "image/png" | "image/webp"
}

export type CallFailure = {
  ok: false
  code: ExtractFailureCode
  message: string
  usage: UsageSummary | null
  served_model: string | null
  refusal_category: string | null
  request_id: string | null
  stop_reason: string | null
}

export type CallSuccess<T> = {
  ok: true
  output: T
  usage: UsageSummary
  served_model: string | null
  request_id: string | null
  stop_reason: string | null
}

export type CallResult<T> = CallSuccess<T> | CallFailure

export type ListingClient = Pick<Anthropic, "beta">

type BetaMessage = Anthropic.Beta.Messages.BetaMessage

const MESSAGES: Partial<Record<ExtractFailureCode, string>> = {
  bad_request: "The photos could not be sent to the model (a file may be damaged or too large).",
  refusal: "The model declined to read these photos. Fill in the listing by hand.",
  max_tokens: "The answer was cut off. Try again with fewer photos.",
  context_window: "Too many photos for one request. Try again with fewer photos.",
}

function imageBlocks(images: ApiImage[]) {
  return images.flatMap((img, index) => [
    { type: "text" as const, text: `Photo ${index + 1}:` },
    {
      type: "image" as const,
      source: { type: "base64" as const, media_type: img.media_type, data: img.data.toString("base64") },
    },
  ])
}

export function buildRequest(input: {
  model: string
  system: string
  content: Array<Record<string, unknown>>
  format: ReturnType<typeof zodOutputFormat>
  maxTokens: number
  effort: "low" | "medium" | "high"
}) {
  const base = {
    model: input.model,
    max_tokens: input.maxTokens,
    system: [{ type: "text" as const, text: input.system, cache_control: { type: "ephemeral" as const } }],
    messages: [{ role: "user" as const, content: input.content }],
  }
  if (!usesModernRequest(input.model)) {
    return { ...base, output_config: { format: input.format } }
  }
  return {
    ...base,
    thinking: { type: "adaptive" as const },
    output_config: { effort: input.effort, format: input.format },
    betas: [FALLBACK_BETA],
    fallbacks: "default" as const,
  }
}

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

function fail(code: ExtractFailureCode, message: string, extra: Partial<CallFailure> = {}): CallFailure {
  return {
    ok: false,
    code,
    message: MESSAGES[code] ?? message,
    usage: null,
    served_model: null,
    refusal_category: null,
    request_id: null,
    stop_reason: null,
    ...extra,
  }
}

export async function callStructured<T>(input: {
  client: ListingClient
  kind: AiCallKind
  params: ReturnType<typeof buildRequest>
  format: { parse: (text: string) => T }
  signal?: AbortSignal
}): Promise<CallResult<T>> {
  let message: BetaMessage
  try {
    message = (await input.client.beta.messages.create(
      input.params as unknown as Anthropic.Beta.Messages.MessageCreateParamsNonStreaming,
      aiRequestOptions(input.kind, input.signal)
    )) as BetaMessage
  } catch (error) {
    // Typed SDK errors only; anything else is a bug and is rethrown there.
    const classified = classifyApiError(error)
    return fail(classified.code, classified.message, { request_id: classified.request_id })
  }
  const usage = summariseUsage(message, input.params.model)
  const common = {
    usage,
    served_model: message.model ?? null,
    request_id: requestIdOf(message),
    stop_reason: message.stop_reason ?? null,
  }
  if (message.stop_reason === "refusal") {
    return fail("refusal", "", { ...common, refusal_category: message.stop_details?.category ?? null })
  }
  if (message.stop_reason === "max_tokens") {
    return fail("max_tokens", "", common)
  }
  if (message.stop_reason === "model_context_window_exceeded") {
    return fail("context_window", "", common)
  }
  if (message.stop_reason !== "end_turn" && message.stop_reason !== "stop_sequence") {
    return fail("unexpected_stop", `The model stopped unexpectedly (${message.stop_reason}).`, common)
  }
  const text = answerText(message)
  if (text === null) {
    return fail("invalid_output", "The model returned no answer.", common)
  }
  try {
    return { ok: true, output: input.format.parse(text), ...common }
  } catch (error) {
    if (error instanceof AnthropicError) {
      return fail("invalid_output", "The model's answer did not match the expected format.", common)
    }
    throw error
  }
}

const extractFormat = zodOutputFormat(ListingExtractionSchema as unknown as ZodType<ListingExtraction>)
const writeFormat = zodOutputFormat(ListingCopySchema as unknown as ZodType<ListingCopy>)
const scanFormat = zodOutputFormat(PhotoScanSchema as unknown as ZodType<PhotoScan>)

export function buildExtractRequest(model: string, images: ApiImage[]) {
  return buildRequest({
    model,
    system: EXTRACT_SYSTEM_PROMPT,
    content: [...imageBlocks(images), { type: "text", text: EXTRACT_USER_INSTRUCTION }],
    format: extractFormat,
    maxTokens: EXTRACT_MAX_TOKENS,
    effort: EXTRACT_EFFORT,
  })
}

/** Photos of one product -> what is printed on it. */
export function extractListing(input: {
  client: ListingClient
  model: string
  images: ApiImage[]
  signal?: AbortSignal
}): Promise<CallResult<ListingExtraction>> {
  return callStructured({
    client: input.client,
    kind: "listing_extract",
    params: buildExtractRequest(input.model, input.images),
    format: extractFormat,
    signal: input.signal,
  })
}

export function buildWriteRequest(model: string, facts: unknown) {
  return buildRequest({
    model,
    system: WRITE_SYSTEM_PROMPT,
    content: [
      {
        type: "text",
        text: `Product facts (JSON):\n${JSON.stringify(facts, null, 2)}\n\nWrite the subtitle, description and one alt text per photo, following the rules. Use only these facts.`,
      },
    ],
    format: writeFormat,
    maxTokens: WRITE_MAX_TOKENS,
    effort: WRITE_EFFORT,
  })
}

/** Catalog facts (text only, never the photos) -> subtitle, description, alt text. */
export function writeListingCopy(input: {
  client: ListingClient
  model: string
  facts: unknown
  signal?: AbortSignal
}): Promise<CallResult<ListingCopy>> {
  return callStructured({
    client: input.client,
    kind: "listing_write",
    params: buildWriteRequest(input.model, input.facts),
    format: writeFormat,
    signal: input.signal,
  })
}

export function buildScanRequest(model: string, images: ApiImage[]) {
  return buildRequest({
    model,
    system: SCAN_SYSTEM_PROMPT,
    content: [...imageBlocks(images), { type: "text", text: SCAN_USER_INSTRUCTION }],
    format: scanFormat,
    maxTokens: SCAN_MAX_TOKENS,
    effort: SCAN_EFFORT,
  })
}

/** Many small photos -> which ones show the same product (bulk upload). */
export function scanPhotos(input: {
  client: ListingClient
  model: string
  images: ApiImage[]
  signal?: AbortSignal
}): Promise<CallResult<PhotoScan>> {
  return callStructured({
    client: input.client,
    kind: "listing_scan",
    params: buildScanRequest(input.model, input.images),
    format: scanFormat,
    signal: input.signal,
  })
}

/** Sum of several calls' usage (extraction + writer) for the log row. */
export function addUsage(...parts: Array<UsageSummary | null | undefined>) {
  const present = parts.filter((p): p is UsageSummary => Boolean(p))
  return {
    input_tokens: present.reduce((s, p) => s + p.input_tokens, 0),
    output_tokens: present.reduce((s, p) => s + p.output_tokens, 0),
    cache_creation_input_tokens: present.reduce((s, p) => s + p.cache_creation_input_tokens, 0),
    cache_read_input_tokens: present.reduce((s, p) => s + p.cache_read_input_tokens, 0),
    cost_usd: roundUsd(present.reduce((s, p) => s + p.cost_usd, 0)),
  }
}

export { LISTING_PROMPT_VERSION }
