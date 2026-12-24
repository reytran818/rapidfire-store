import { createStep, createWorkflow, StepResponse, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import { MedusaError } from "@medusajs/framework/utils"
import type { MedusaContainer } from "@medusajs/framework/types"
import { aiModel, getAnthropic, isAiEnabled } from "../../lib/ai/client"
import { mayHaveBeenBilled } from "../../lib/ai/coa/extract"
import { PRICE_TABLE, priceFor, roundUsd } from "../../lib/ai/coa/pricing"
import { feelingsInput, feelingsProvenance } from "../../lib/ai/feelings/normalise"
import { FEELINGS_PROMPT_VERSION } from "../../lib/ai/feelings/prompt"
import { FeelingsInputSchema, type FeelingsInput, type FeelingsSuggestion } from "../../lib/ai/feelings/schema"
import { FEELINGS_MAX_TOKENS, suggestFeelings } from "../../lib/ai/feelings/suggest"
import { normaliseStrainType } from "../../lib/lab-data/vocab"
import { reserveWithLimits } from "../listing/generate-listing"
import { listingService, loadGeneration, type GenerationRow } from "../listing/shared"
import { loadProducts, type LoadedProduct } from "./load-products"

export const FEELINGS_DISABLED_MESSAGE = "Set ANTHROPIC_API_KEY to enable feelings suggestions. AI_FEATURES=off also disables them."
export function productFeelingsInput(product: LoadedProduct, strainType?: string | null): FeelingsInput {
  const p = product.profile
  return FeelingsInputSchema.parse({ title: product.title, strain_type: normaliseStrainType(strainType === undefined ? String(p?.strain_type ?? "") : strainType ?? ""), brand: Array.isArray(p?.brands) ? p.brands.join(", ") : null, category: product.categories[0] ?? null, lineage: typeof p?.lineage === "string" ? p.lineage : null, subcategory: typeof p?.subcategory === "string" ? p.subcategory : null })
}

export type SuggestFeelingsInput = {
  actor_id: string | null
  product_id?: string
  generation_id?: string
  facts?: FeelingsInput
  strain_type?: string | null
}

type SuggestionResponse = { terms: string[]; generation_id: string | null; message: string | null }

const suggestFeelingsStep = createStep("suggest-product-feelings", async (input: SuggestFeelingsInput, { container }) => {
  if (!isAiEnabled() || !process.env.ANTHROPIC_API_KEY) {
    return new StepResponse<SuggestionResponse>({ terms: [] as string[], generation_id: null as string | null, message: FEELINGS_DISABLED_MESSAGE })
  }
  let facts: FeelingsInput
  if (input.product_id) {
    const [product] = await loadProducts(container, [input.product_id])
    if (!product) throw new MedusaError(MedusaError.Types.NOT_FOUND, "Product not found")
    if (Array.isArray(product.state.effects) && product.state.effects.length) {
      return new StepResponse<SuggestionResponse>({ terms: [] as string[], generation_id: null as string | null, message: "Feelings are already entered. Edit them by hand to preserve staff work." })
    }
    facts = productFeelingsInput(product, input.strain_type)
  } else {
    const row = await loadGeneration(container, input.generation_id ?? "")
    if (row.kind !== "draft" || row.status !== "succeeded" || row.product_id) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Open an unsaved new-product draft first.")
    facts = FeelingsInputSchema.parse(feelingsInput(input.facts!))
  }
  if (!facts.strain_type && !facts.lineage?.trim()) {
    return new StepResponse<SuggestionResponse>({ terms: [] as string[], generation_id: null as string | null, message: "Add a strain type or known lineage first. A product name alone is not enough to suggest feelings." })
  }
  const model = aiModel("feelings")
  const { price } = priceFor(model)
  // Includes bounded input, system prompt and schema, all uncached at the higher write rate.
  const reservation = roundUsd((4000 * Math.max(price.input, price.cache_write) + FEELINGS_MAX_TOKENS * price.output) / 1_000_000)
  const service = listingService(container)
  const row = await reserveWithLimits(container, { actor_id: input.actor_id, reservation }, async () => {
    return await service.createListingGenerations({ kind: "feelings", status: "running", created_by: input.actor_id, product_id: input.product_id ?? null, batch_id: input.generation_id ?? null, model, prompt_version: FEELINGS_PROMPT_VERSION, reserved_usd: reservation, price_table_date: PRICE_TABLE.as_of, compliance: { inputs: facts } } as never) as unknown as { id: string }
  })
  try {
    const result = await suggestFeelings({ client: getAnthropic(), model, facts })
    const usage = result.usage
    await service.updateListingGenerations({
      id: row.id, status: result.ok ? "succeeded" : "failed", reserved_usd: 0,
      served_model: result.served_model, request_id: result.request_id, stop_reason: result.stop_reason,
      refusal_category: result.ok ? null : result.refusal_category,
      input_tokens: usage?.input_tokens ?? 0, output_tokens: usage?.output_tokens ?? 0,
      cache_creation_input_tokens: usage?.cache_creation_input_tokens ?? 0, cache_read_input_tokens: usage?.cache_read_input_tokens ?? 0,
      usage: { feelings: usage?.raw ?? null }, cost_usd: usage?.cost_usd ?? (!result.ok && mayHaveBeenBilled(result.code) ? reservation : 0),
      output: result.ok ? result.output : null, error_code: result.ok ? null : result.code, error: result.ok ? null : result.message,
    } as never)
    return new StepResponse<SuggestionResponse>({ terms: result.ok ? result.output.terms : [], generation_id: row.id, message: result.ok ? null : result.message })
  } catch {
    await service.updateListingGenerations({ id: row.id, status: "failed", reserved_usd: 0, cost_usd: reservation, error_code: "internal_error", error: "Feelings could not be suggested. Enter them by hand or try again." } as never)
    return new StepResponse<SuggestionResponse>({ terms: [] as string[], generation_id: row.id, message: "Feelings could not be suggested. Enter them by hand or try again." })
  }
})

export const suggestFeelingsWorkflow = createWorkflow("suggest-product-feelings", (input: SuggestFeelingsInput) => new WorkflowResponse(suggestFeelingsStep(input)))

/** Only an unchanged, target-bound, successful suggestion can carry AI provenance. */
export async function verifiedFeelingsProvenance(container: MedusaContainer, input: { terms: string[]; source?: string; suggestion_id?: string; product_id?: string; generation_id?: string; facts: FeelingsInput }) {
  let suggestion: FeelingsSuggestion | null = null
  if (input.source === "ai_suggested" && input.suggestion_id) {
    const [row] = await listingService(container).listListingGenerations({ id: input.suggestion_id }, { take: 1 }) as unknown as GenerationRow[]
    const storedFacts = FeelingsInputSchema.safeParse(row?.compliance?.inputs)
    if (row?.kind === "feelings" && row.status === "succeeded" && (row.product_id ?? null) === (input.product_id ?? null) && (row.batch_id ?? null) === (input.generation_id ?? null) && storedFacts.success && JSON.stringify(feelingsInput(storedFacts.data)) === JSON.stringify(feelingsInput(input.facts))) {
      const terms = (row.output as { terms?: string[] } | null)?.terms
      if (Array.isArray(terms)) suggestion = { terms, model: row.served_model ?? row.model, suggested_at: new Date(row.created_at).toISOString() }
    }
  }
  if (input.source === "ai_suggested" && !suggestion) {
    throw new MedusaError(MedusaError.Types.CONFLICT, "This suggestion no longer matches the product. Suggest again, or enter feelings by hand.")
  }
  return feelingsProvenance(input.terms, suggestion)
}
