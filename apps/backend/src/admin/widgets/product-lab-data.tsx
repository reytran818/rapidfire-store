import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { AdminProduct, DetailWidgetProps } from "@medusajs/framework/types"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Badge, Button, Container, Heading, Text } from "@medusajs/ui"
import { useState, type ReactNode } from "react"
import { CompletenessBadges } from "../components/lab-data/completeness-badges"
import { LabEditDrawer } from "../components/lab-data/lab-edit-drawer"
import { FeelingsSuggestionControl, useFeelingsSuggestion } from "../components/lab-data/feelings-suggestion"
import { getProduct, saveProduct } from "../lib/lab-api"
import { formatDate, formatDateTime, humanTerm, isPlaceholderZero, PHOTO_STATE_LABEL, SOURCE_LABEL } from "../lib/lab-format"
import type { LabProduct, LabValue } from "../lib/lab-types"

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="grid grid-cols-2 items-start gap-4 px-6 py-3">
    <Text size="small" weight="plus" leading="compact" className="text-ui-fg-subtle">
      {label}
    </Text>
    <div className="text-ui-fg-base text-sm leading-5">{children}</div>
  </div>
)

const Empty = () => <span className="text-ui-fg-muted">Not entered</span>

const num = (value: LabValue, suffix: string) => (typeof value === "number" ? `${value}${suffix}` : null)

const Terms = ({ terms }: { terms: LabValue }) =>
  Array.isArray(terms) && terms.length ? (
    <div className="flex flex-wrap gap-1">
      {terms.map((term) => (
        <Badge key={term} size="2xsmall" color="blue">
          {humanTerm(term)}
        </Badge>
      ))}
    </div>
  ) : (
    <Empty />
  )

const Details = ({ product }: { product: LabProduct }) => {
  const { lab, lab_meta: meta } = product
  const zeroPlaceholder = isPlaceholderZero(product)
  const unit = lab.potency_unit ?? (product.expected_unit === "mg" || product.expected_unit === "percent" ? product.expected_unit : null)
  const percent = [num(lab.thc_percentage, "%") && `THC ${num(lab.thc_percentage, "%")}`, num(lab.cbd_percentage, "%") && `CBD ${num(lab.cbd_percentage, "%")}`, num(lab.total_cannabinoids_percentage, "%") && `Total ${num(lab.total_cannabinoids_percentage, "%")}`].filter(Boolean)
  const mg = [
    num(lab.thc_mg_per_unit, " mg") && `THC ${num(lab.thc_mg_per_unit, " mg")} per unit`,
    num(lab.thc_mg_total, " mg") && `THC ${num(lab.thc_mg_total, " mg")} total`,
    num(lab.cbd_mg_per_unit, " mg") && `CBD ${num(lab.cbd_mg_per_unit, " mg")} per unit`,
    num(lab.cbd_mg_total, " mg") && `CBD ${num(lab.cbd_mg_total, " mg")} total`,
  ].filter(Boolean)
  const potency = zeroPlaceholder ? [] : unit === "mg" ? mg : [...percent, ...(unit === null ? mg : [])]

  return (
    <div className="divide-y">
      <Row label="Potency">
        {potency.length ? (
          <div className="flex flex-col">
            {potency.map((p) => (
              <span key={String(p)}>{p}</span>
            ))}
          </div>
        ) : (
          <Empty />
        )}
      </Row>
      <Row label="Strain type">{lab.strain_type ? humanTerm(String(lab.strain_type)) : <Empty />}</Row>
      <Row label="Feelings">
        <Terms terms={lab.effects} />
        {meta.effects_source === "ai_suggested" && <Text size="small" className="text-ui-fg-subtle">AI suggested. Not lab tested.</Text>}
      </Row>
      <Row label="Terpenes">
        <Terms terms={lab.terpenes} />
      </Row>
      <Row label="Lab">
        {lab.lab_name || lab.lab_tested_at || lab.lab_batch_id ? (
          <div className="flex flex-col">
            {lab.lab_name && <span>{String(lab.lab_name)}</span>}
            {lab.lab_tested_at && <span className="text-ui-fg-subtle">Tested {formatDate(String(lab.lab_tested_at))}</span>}
            {lab.lab_batch_id && <span className="text-ui-fg-subtle">Batch {String(lab.lab_batch_id)}</span>}
          </div>
        ) : (
          <Empty />
        )}
      </Row>
      <Row label="COA">
        {lab.coa_url ? (
          <a
            href={String(lab.coa_url)}
            target="_blank"
            rel="noopener noreferrer"
            className="text-ui-fg-interactive hover:text-ui-fg-interactive-hover break-all"
          >
            Open certificate
          </a>
        ) : (
          <Empty />
        )}
      </Row>
      <Row label="Last update">
        {meta.lab_updated_at ? (
          <span>
            {formatDateTime(meta.lab_updated_at)}
            {meta.data_source ? ` (${SOURCE_LABEL[meta.data_source]})` : ""}
          </span>
        ) : (
          <span className="text-ui-fg-muted">Never</span>
        )}
      </Row>
    </div>
  )
}

const ProductLabDataWidget = ({ data }: DetailWidgetProps<AdminProduct>) => {
  const [editing, setEditing] = useState(false)
  const { data: result, isLoading, isError } = useQuery({
    queryKey: ["lab-data", "product", data.id],
    queryFn: () => getProduct(data.id),
  })
  const product = result?.product ?? null
  const queryClient = useQueryClient()
  const empty = !Array.isArray(product?.lab.effects) || !product.lab.effects.length
  const feelings = useFeelingsSuggestion({ productId: data.id, strainType: typeof product?.lab.strain_type === "string" ? product.lab.strain_type : null, empty, active: Boolean(product) })
  const saveFeelings = useMutation({
    mutationFn: () => saveProduct(data.id, { effects: feelings.data!.terms, effects_source: "ai_suggested", effects_generation_id: feelings.data!.generation_id! }),
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: ["lab-data"] }) },
  })

  return (
    <Container className="divide-y p-0">
      <div className="flex items-center justify-between px-6 py-4">
        <div className="flex flex-col gap-y-1">
          <Heading level="h2">Lab data</Heading>
          {product && <CompletenessBadges completeness={product.completeness} />}
          {product && <Text size="small" className="text-ui-fg-subtle">Photo: {PHOTO_STATE_LABEL[product.photo_state]}</Text>}
        </div>
        <Button size="small" variant="secondary" disabled={!product} onClick={() => setEditing(true)}>
          Edit
        </Button>
      </div>
      {isLoading ? (
        <Text className="text-ui-fg-subtle px-6 py-4">Loading...</Text>
      ) : isError || !product ? (
        <Text className="text-ui-fg-error px-6 py-4">Could not load lab data for this product.</Text>
      ) : (
        <Details product={product} />
      )}
      {product && <div className="flex flex-col gap-y-3 px-6 py-4">
        <FeelingsSuggestionControl suggestion={feelings} empty={empty} hasSavedFeelings={!empty} />
        {empty && feelings.data?.terms.length ? <>
          <Text size="small" weight="plus">Feelings (AI suggested)</Text>
          <Terms terms={feelings.data.terms} />
          <div className="flex gap-2">
            <Button size="small" isLoading={saveFeelings.isPending} onClick={() => saveFeelings.mutate()}>Save feelings</Button>
            <Button size="small" variant="secondary" onClick={() => setEditing(true)}>Edit feelings</Button>
          </div>
        </> : null}
        {saveFeelings.error && <Text role="alert" className="text-ui-fg-error">{saveFeelings.error.message}</Text>}
      </div>}
      <LabEditDrawer product={product} open={editing} onOpenChange={setEditing} />
    </Container>
  )
}

export const config = defineWidgetConfig({
  zone: "product.details.after",
})

export default ProductLabDataWidget
