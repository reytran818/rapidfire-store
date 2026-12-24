import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod"
import { buildRequest, callStructured, type CallResult, type ListingClient } from "../listing/extract"
import { feelingsInput, normaliseFeelings } from "./normalise"
import { FEELINGS_SYSTEM_PROMPT } from "./prompt"
import { FeelingsOutputSchema, type FeelingsInput } from "./schema"

export const FEELINGS_MAX_TOKENS = 512
export async function suggestFeelings(input: { client: ListingClient; model: string; facts: FeelingsInput }): Promise<CallResult<{ terms: string[] }>> {
  const facts = feelingsInput(input.facts)
  const fail = (message: string): CallResult<{ terms: string[] }> => ({ ok: false, code: "invalid_output", message, usage: null, served_model: null, request_id: null, stop_reason: null, refusal_category: null })
  if (!facts.strain_type && !facts.lineage?.trim()) return fail("Add a strain type or known lineage first. A product name alone is not enough to suggest feelings.")
  const format = zodOutputFormat(FeelingsOutputSchema)
  const result = await callStructured({
    client: input.client,
    kind: "feelings",
    params: buildRequest({ model: input.model, system: FEELINGS_SYSTEM_PROMPT, content: [{ type: "text", text: JSON.stringify(facts) }], format, maxTokens: FEELINGS_MAX_TOKENS, effort: "low" }),
    format,
  })
  if (!result.ok) return { ...result, message: "Feelings could not be suggested. Enter them by hand or try again." }
  const normal = normaliseFeelings(result.output.terms)
  return normal.reason ? { ...fail(normal.reason), usage: result.usage, served_model: result.served_model, request_id: result.request_id, stop_reason: result.stop_reason } : { ...result, output: { terms: normal.terms } }
}
