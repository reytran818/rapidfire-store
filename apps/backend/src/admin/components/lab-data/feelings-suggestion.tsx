import { useQuery } from "@tanstack/react-query"
import { Button, Text } from "@medusajs/ui"
import { useEffect, useRef } from "react"

export type FeelingsResult = { terms: string[]; generation_id: string | null; message: string | null }
export type FeelingsFacts = { title: string; strain_type: string | null; brand: string | null; category: string | null; lineage: string | null; subcategory: string | null }

export function useFeelingsSuggestion(input: { productId?: string; generationId?: string; facts?: FeelingsFacts; strainType?: string | null; empty: boolean; active: boolean; auto?: boolean }) {
  const attempted = useRef(false)
  useEffect(() => { attempted.current = false }, [input.productId, input.generationId])
  const status = useQuery({
    queryKey: ["feelings-status"],
    queryFn: async () => {
      const response = await fetch("/admin/listing-assistant/status", { credentials: "include" })
      if (!response.ok) throw new Error("Could not check AI availability.")
      return await response.json() as { feelings_enabled: boolean }
    },
    enabled: input.active,
    staleTime: 60_000,
    retry: false,
  })
  const query = useQuery({
    queryKey: ["feelings-suggestion", input.productId ?? input.generationId, input.productId ? input.strainType : input.facts],
    queryFn: async (): Promise<FeelingsResult> => {
      const path = input.productId
        ? `/admin/lab-data/products/${input.productId}/feelings/suggest`
        : `/admin/listing-assistant/generations/${input.generationId}/feelings/suggest`
      const response = await fetch(path, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input.productId ? { strain_type: input.strainType } : input.facts) })
      const body = await response.json()
      if (!response.ok) throw new Error(body.message ?? "Could not suggest feelings.")
      return body
    },
    enabled: false,
    staleTime: Infinity,
    retry: false,
  })
  const ready = input.active && input.empty && status.data?.feelings_enabled === true
  const refetch = query.refetch
  useEffect(() => {
    if (ready && input.auto !== false && !attempted.current && (input.strainType || input.facts?.strain_type || input.facts?.lineage)) {
      attempted.current = true
      if (!query.data && query.status === "pending") void refetch({ cancelRefetch: false })
    }
  }, [ready, input.auto, input.strainType, input.facts?.strain_type, input.facts?.lineage, query.data, query.status, refetch])
  return { ...query, ready, enabled: status.data?.feelings_enabled, statusError: status.isError }
}

export function FeelingsSuggestionControl({ suggestion, empty, onSuggest, hasSavedFeelings = false }: { suggestion: ReturnType<typeof useFeelingsSuggestion>; empty: boolean; onSuggest?: () => void; hasSavedFeelings?: boolean }) {
  return <div className="flex flex-col gap-y-2">
    <Button type="button" size="small" variant="secondary" isLoading={suggestion.isFetching} disabled={!suggestion.ready || suggestion.isFetching} onClick={() => { onSuggest?.(); void suggestion.refetch({ cancelRefetch: false }) }}>Suggest feelings</Button>
    <Text size="small" className="text-ui-fg-subtle" role="status">
      {suggestion.enabled === false ? "AI feelings suggestions are off. Set ANTHROPIC_API_KEY to enable; AI_FEATURES=off disables them."
        : suggestion.statusError ? "Could not check AI availability. Manual entry is available."
        : hasSavedFeelings ? "Feelings are already entered. Edit them by hand to preserve staff work."
        : suggestion.isFetching ? "Suggesting feelings... Nothing is saved yet."
        : suggestion.error ? suggestion.error.message
        : suggestion.data?.message ?? (suggestion.data?.terms.length ? "AI suggested. Review and Save to keep them. Not lab tested." : !empty ? "Edit feelings by hand to preserve staff work." : "AI guesses from strain type or known lineage. Review and Save to keep them. Not lab tested.")}
    </Text>
  </div>
}
