import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { AdminProduct, DetailWidgetProps } from "@medusajs/framework/types"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Alert, Button, Container, Heading, Input, Text, toast } from "@medusajs/ui"
import { useEffect, useState } from "react"
import { request } from "../lib/inventory-api"

type PhotoAlt = { id: string; url: string; alt: string | null; alt_source: string | null }

// Product page: describe each photo for screen readers ("alt text"). It is the place the publish checklist and the
// catalog health report point to when a photo has no description.
const ProductPhotoDescriptionsWidget = ({ data: product }: DetailWidgetProps<AdminProduct>) => {
  const queryClient = useQueryClient()
  const key = ["photo-descriptions", product.id]
  const { data, error } = useQuery({
    queryKey: key,
    queryFn: () => request<{ images: PhotoAlt[] }>(`/admin/catalog-health/products/${encodeURIComponent(product.id)}/image-alt`),
  })
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [problem, setProblem] = useState<string | null>(null)
  const [flags, setFlags] = useState<string[]>([])
  useEffect(() => {
    if (data) setDraft(Object.fromEntries(data.images.map((i) => [i.id, i.alt ?? ""])))
  }, [data])

  const save = useMutation({
    mutationFn: (acknowledge: boolean) => {
      const changed = (data?.images ?? []).filter((i) => (draft[i.id] ?? "").trim() !== (i.alt ?? ""))
      return request<{ updated: number }>(`/admin/catalog-health/products/${encodeURIComponent(product.id)}/image-alt`, {
        method: "POST",
        body: JSON.stringify({ images: changed.map((i) => ({ id: i.id, alt: draft[i.id]?.trim() || null })), acknowledge_flags: acknowledge }),
      })
    },
    onSuccess: (result) => {
      setProblem(null)
      setFlags([])
      toast.success(result.updated ? "Photo descriptions saved" : "Nothing changed")
      queryClient.invalidateQueries({ queryKey: key })
      queryClient.invalidateQueries({ queryKey: ["listing-assistant", "product", product.id] })
      queryClient.invalidateQueries({ queryKey: ["catalog-health"] })
    },
    onError: (e: Error & { violations?: Array<{ match: string }> }) => {
      const message = e.message || "Could not save"
      setProblem(message)
      // The route asks for confirmation of flagged wording before saving it.
      setFlags(/confirm the flagged wording/i.test(message) ? [message] : [])
    },
  })

  if (error) return null
  if (!data || data.images.length === 0) return null
  const dirty = data.images.some((i) => (draft[i.id] ?? "").trim() !== (i.alt ?? ""))
  const missing = data.images.filter((i) => !i.alt).length

  return (
    <Container className="divide-y p-0">
      <div className="px-6 py-4">
        <Heading level="h2">Photo descriptions</Heading>
        <Text size="small" className="text-ui-fg-subtle">
          Describe what each photo shows, in plain words, for people using a screen reader. {missing ? `${missing} photo${missing === 1 ? " has" : "s have"} no description yet.` : "Every photo has a description."}
        </Text>
      </div>
      <ul className="flex flex-col divide-y">
        {data.images.map((image, n) => (
          <li key={image.id} className="flex items-center gap-3 px-6 py-3">
            <img src={image.url} alt="" className="h-12 w-12 rounded object-contain" />
            <div className="flex-1">
              <label className="txt-compact-small-plus" htmlFor={`alt-${image.id}`}>Photo {n + 1}</label>
              <Input
                id={`alt-${image.id}`}
                size="small"
                maxLength={300}
                value={draft[image.id] ?? ""}
                placeholder="For example: a glass jar of dried flower on a white table"
                onChange={(e) => setDraft((d) => ({ ...d, [image.id]: e.target.value }))}
              />
            </div>
          </li>
        ))}
      </ul>
      <div className="flex flex-col gap-2 px-6 py-3">
        {problem && <Alert variant="error">{problem}</Alert>}
        <div className="flex gap-2">
          <Button size="small" isLoading={save.isPending} disabled={!dirty} onClick={() => save.mutate(false)}>Save descriptions</Button>
          {flags.length > 0 && (
            <Button size="small" variant="secondary" isLoading={save.isPending} onClick={() => save.mutate(true)}>I checked the wording, save anyway</Button>
          )}
        </div>
      </div>
    </Container>
  )
}

export const config = defineWidgetConfig({ zone: "product.details.after" })

export default ProductPhotoDescriptionsWidget
