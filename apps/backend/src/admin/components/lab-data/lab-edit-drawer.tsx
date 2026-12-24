import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  Alert,
  Badge,
  Button,
  Drawer,
  Hint,
  Input,
  Label,
  Select,
  Text,
  toast,
} from "@medusajs/ui"
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { getVocabulary, LabApiError, saveProduct } from "../../lib/lab-api"
import { FIELD_LABELS, isPlaceholderZero } from "../../lib/lab-format"
import type { Issue, LabFieldName, LabProduct, LabValue } from "../../lib/lab-types"
import { CoaReaderModal, COA_DISABLED_TEXT, useCoaStatus } from "./coa-reader-modal"
import { CompletenessBadges } from "./completeness-badges"
import { FeelingsSuggestionControl, useFeelingsSuggestion } from "./feelings-suggestion"
import { TagInput } from "./tag-input"

type Form = {
  potency_unit: string
  strain_type: string
  thc_percentage: string
  cbd_percentage: string
  total_cannabinoids_percentage: string
  thc_mg_per_unit: string
  cbd_mg_per_unit: string
  thc_mg_total: string
  cbd_mg_total: string
  effects: string[]
  terpenes: string[]
  lab_name: string
  lab_tested_at: string
  lab_batch_id: string
  coa_url: string
}

const PERCENT_FIELDS = ["thc_percentage", "cbd_percentage", "total_cannabinoids_percentage"] as const
const MG_FIELDS = ["thc_mg_per_unit", "cbd_mg_per_unit", "thc_mg_total", "cbd_mg_total"] as const
const UNSET = "unset"

const text = (value: LabValue | undefined) =>
  value === null || value === undefined || Array.isArray(value) ? "" : String(value)

function toForm(product: LabProduct): Form {
  const lab = product.lab
  // The old import stored 0 for "unknown"; show it as empty so nobody mistakes it for a result.
  const zero = isPlaceholderZero(product)
  const pot = (v: LabValue) => (zero && v === 0 ? "" : text(v))
  return {
    potency_unit: text(lab.potency_unit),
    strain_type: text(lab.strain_type),
    thc_percentage: pot(lab.thc_percentage),
    cbd_percentage: pot(lab.cbd_percentage),
    total_cannabinoids_percentage: pot(lab.total_cannabinoids_percentage),
    thc_mg_per_unit: pot(lab.thc_mg_per_unit),
    cbd_mg_per_unit: pot(lab.cbd_mg_per_unit),
    thc_mg_total: pot(lab.thc_mg_total),
    cbd_mg_total: pot(lab.cbd_mg_total),
    effects: Array.isArray(lab.effects) ? lab.effects : [],
    terpenes: Array.isArray(lab.terpenes) ? lab.terpenes : [],
    lab_name: text(lab.lab_name),
    lab_tested_at: text(lab.lab_tested_at),
    lab_batch_id: text(lab.lab_batch_id),
    coa_url: text(lab.coa_url),
  }
}

// Only fields the person changed are sent. Emptying a saved value erases it.
export function buildPatch(original: Form, form: Form) {
  const patch: Partial<Record<LabFieldName, string | string[] | null>> = {}
  for (const key of Object.keys(form) as Array<keyof Form>) {
    const a = original[key]
    const b = form[key]
    const same = Array.isArray(a) && Array.isArray(b) ? a.join("\u0000") === b.join("\u0000") : a === b
    if (same) {
      continue
    }
    if (Array.isArray(b)) {
      patch[key as LabFieldName] = b.length ? b : null
    } else {
      patch[key as LabFieldName] = b.trim() === "" ? null : b.trim()
    }
  }
  return patch
}

const Field = ({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string
  label: string
  hint?: string
  error?: string
  children: ReactNode
}) => (
  <div className="flex flex-col gap-y-1">
    <Label htmlFor={id} size="small" weight="plus">
      {label}
    </Label>
    {children}
    {error ? (
      <Hint variant="error">{error}</Hint>
    ) : hint ? (
      <Hint>{hint}</Hint>
    ) : null}
  </div>
)

type Props = {
  product: LabProduct | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved?: (product: LabProduct) => void
}

export const LabEditDrawer = ({ product, open, onOpenChange, onSaved }: Props) => {
  const queryClient = useQueryClient()
  const original = useMemo(() => (product ? toForm(product) : null), [product])
  const [form, setForm] = useState<Form | null>(original)
  const [issues, setIssues] = useState<Issue[]>([])
  const [topError, setTopError] = useState<string | null>(null)
  // AI lab-certificate reader (src/admin/components/lab-data/coa-*).
  const [reading, setReading] = useState(false)
  const { data: coaStatus } = useCoaStatus(open)

  useEffect(() => {
    setForm(original)
    setIssues([])
    setTopError(null)
  }, [original, open])

  const { data: vocab } = useQuery({
    queryKey: ["lab-data", "vocabulary"],
    queryFn: getVocabulary,
    staleTime: Infinity,
    enabled: open,
  })

  const feelingsEdited = useRef(false)
  const [feelingsId, setFeelingsId] = useState<string | null>(null)
  const feelings = useFeelingsSuggestion({ productId: product?.product_id, strainType: form?.strain_type || null, empty: !original?.effects.length && !form?.effects.length, active: open })
  useEffect(() => {
    setFeelingsId(null)
    feelingsEdited.current = false
  }, [original, open])
  useEffect(() => {
    if (!open || original?.effects.length || feelingsEdited.current || !feelings.data?.terms.length) return
    setForm((current) => current && current.effects.length === 0 ? { ...current, effects: feelings.data!.terms } : current)
    setFeelingsId(feelings.data.generation_id)
  }, [feelings.data, open, original])

  const save = useMutation({
    mutationFn: (patch: ReturnType<typeof buildPatch>) => saveProduct(product!.product_id, { ...patch, ...(patch.effects !== undefined ? { effects_source: feelingsId ? "ai_suggested" : "staff", ...(feelingsId ? { effects_generation_id: feelingsId } : {}) } : {}) }),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ["lab-data"] })
      if (result.warnings.length) {
        toast.warning("Saved with notes", {
          description: result.warnings.map((w) => w.message).join(" "),
          duration: 10000,
        })
      } else {
        toast.success("Lab data saved")
      }
      onSaved?.(result.product)
      onOpenChange(false)
    },
    onError: (error) => {
      if (error instanceof LabApiError) {
        setIssues(error.issues)
        setTopError(error.issues.length ? "Some values need fixing. See the highlighted fields." : error.message)
      } else {
        setTopError("Something went wrong. Try again.")
      }
    },
  })

  if (!product || !form || !original) {
    return null
  }

  const set = <K extends keyof Form>(key: K, value: Form[K]) => {
    const clearSuggestion = key === "strain_type" && Boolean(feelingsId)
    if (clearSuggestion) setFeelingsId(null)
    setForm((current) => current ? { ...current, [key]: value, ...(clearSuggestion ? { effects: [] } : {}) } : current)
  }
  const errorFor = (field: LabFieldName) => issues.find((i) => i.field === field)?.message

  const patch = buildPatch(original, form)
  const dirty = Object.keys(patch).length > 0

  const chosenUnit = form.potency_unit === "percent" || form.potency_unit === "mg" ? form.potency_unit : null
  const expected =
    product.expected_unit === "percent" || product.expected_unit === "mg" ? product.expected_unit : null
  const unit = chosenUnit ?? expected
  const showPercent = unit !== "mg"
  const showMg = unit !== "percent"

  const strainOptions = ["indica", "sativa", "hybrid", "cbd"]
  if (form.strain_type && !strainOptions.includes(form.strain_type)) {
    strainOptions.push(form.strain_type)
  }

  const numberField = (key: (typeof PERCENT_FIELDS)[number] | (typeof MG_FIELDS)[number], hint?: string) => (
    <Field id={`lab-${key}`} label={FIELD_LABELS[key]} hint={hint} error={errorFor(key)}>
      <Input
        id={`lab-${key}`}
        size="small"
        inputMode="decimal"
        value={form[key]}
        placeholder={key.includes("mg") ? "e.g. 10" : "e.g. 24.1"}
        aria-invalid={!!errorFor(key)}
        onChange={(e) => set(key, e.target.value)}
      />
    </Field>
  )

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <Drawer.Content>
        <Drawer.Header>
          <div className="flex flex-col gap-y-1">
            <Drawer.Title>Lab data: {product.title}</Drawer.Title>
            <Drawer.Description>
              Type values exactly as the COA shows them. Empty boxes are left as they are.
            </Drawer.Description>
          </div>
        </Drawer.Header>
        <Drawer.Body className="flex flex-col gap-y-6 overflow-y-auto">
          {topError && <Alert variant="error">{topError}</Alert>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Text size="small" className="text-ui-fg-subtle">
              {coaStatus && !coaStatus.enabled
                ? `Reading certificates automatically is off. ${COA_DISABLED_TEXT}.`
                : "Have the certificate? Let the reader fill this in for you to check."}
            </Text>
            <Button
              size="small"
              variant="secondary"
              disabled={!coaStatus?.enabled}
              onClick={() => setReading(true)}
            >
              Read lab certificate
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <CompletenessBadges completeness={product.completeness} />
            {product.categories.map((c) => (
              <Badge key={c} size="2xsmall" color="grey">
                {c}
              </Badge>
            ))}
          </div>
          {expected && (
            <Alert variant="info">
              {product.categories.join(", ") || "This product"} is normally measured in{" "}
              {expected === "percent" ? "percent (%)" : "milligrams (mg)"}.
            </Alert>
          )}

          <section className="flex flex-col gap-y-4">
            <Text weight="plus">Potency</Text>
            <Field
              id="lab-potency_unit"
              label="Potency unit"
              hint="Percent for flower, vapes and concentrates. Milligrams for edibles and tinctures. Left empty it is set from the values you enter."
              error={errorFor("potency_unit")}
            >
              <Select
                size="small"
                value={form.potency_unit || UNSET}
                onValueChange={(v) => set("potency_unit", v === UNSET ? "" : v)}
              >
                <Select.Trigger id="lab-potency_unit">
                  <Select.Value placeholder="Not set" />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value={UNSET}>Not set</Select.Item>
                  <Select.Item value="percent">Percent (%)</Select.Item>
                  <Select.Item value="mg">Milligrams (mg)</Select.Item>
                </Select.Content>
              </Select>
            </Field>
            {showPercent && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                {numberField("thc_percentage", "0 to 100, up to 2 decimals.")}
                {numberField("cbd_percentage", "THC + CBD cannot pass 100.")}
                {numberField("total_cannabinoids_percentage")}
              </div>
            )}
            {showMg && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {numberField("thc_mg_per_unit", "mg in one piece or serving.")}
                {numberField("thc_mg_total", "mg in the whole package.")}
                {numberField("cbd_mg_per_unit")}
                {numberField("cbd_mg_total")}
              </div>
            )}
          </section>

          <section className="flex flex-col gap-y-4">
            <Text weight="plus">Profile</Text>
            <Field id="lab-strain_type" label="Strain type" error={errorFor("strain_type")}>
              <Select
                size="small"
                value={form.strain_type || UNSET}
                onValueChange={(v) => set("strain_type", v === UNSET ? "" : v)}
              >
                <Select.Trigger id="lab-strain_type">
                  <Select.Value placeholder="Not set" />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value={UNSET}>Not set</Select.Item>
                  {strainOptions.map((option) => (
                    <Select.Item key={option} value={option}>
                      {option === "cbd" ? "CBD" : option.charAt(0).toUpperCase() + option.slice(1)}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select>
            </Field>
            <Field
              id="lab-effects"
              label={feelingsId || (!feelingsEdited.current && product.lab_meta.effects_source === "ai_suggested") ? "Feelings (AI suggested)" : "Feelings"}
              hint="Type a word and press Enter. Similar words are matched (for example uplifting becomes uplifted)."
              error={errorFor("effects")}
            >
              <TagInput
                id="lab-effects"
                value={form.effects}
                onChange={(v) => { set("effects", v); feelingsEdited.current = true; setFeelingsId(null) }}
                suggestions={vocab?.effects ?? []}
                placeholder="relaxed, happy, focused"
              />
            </Field>
            <FeelingsSuggestionControl suggestion={feelings} empty={!form.effects.length} hasSavedFeelings={original.effects.length > 0} onSuggest={() => { feelingsEdited.current = false }} />
            <Field
              id="lab-terpenes"
              label="Terpenes"
              hint="Names from the COA terpene panel, for example limonene or myrcene."
              error={errorFor("terpenes")}
            >
              <TagInput
                id="lab-terpenes"
                value={form.terpenes}
                onChange={(v) => set("terpenes", v)}
                suggestions={vocab?.terpenes ?? []}
                placeholder="limonene, myrcene"
              />
            </Field>
          </section>

          <section className="flex flex-col gap-y-4">
            <Text weight="plus">Certificate of analysis</Text>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field id="lab-lab_name" label="Lab name" error={errorFor("lab_name")}>
                <Input
                  id="lab-lab_name"
                  size="small"
                  value={form.lab_name}
                  onChange={(e) => set("lab_name", e.target.value)}
                />
              </Field>
              <Field
                id="lab-lab_tested_at"
                label="Test date"
                hint="The date the lab tested the sample, not today's date."
                error={errorFor("lab_tested_at")}
              >
                <Input
                  id="lab-lab_tested_at"
                  size="small"
                  type="date"
                  value={form.lab_tested_at}
                  max={new Date().toISOString().slice(0, 10)}
                  onChange={(e) => set("lab_tested_at", e.target.value)}
                />
              </Field>
              <Field id="lab-lab_batch_id" label="Batch ID" error={errorFor("lab_batch_id")}>
                <Input
                  id="lab-lab_batch_id"
                  size="small"
                  value={form.lab_batch_id}
                  onChange={(e) => set("lab_batch_id", e.target.value)}
                />
              </Field>
              <Field
                id="lab-coa_url"
                label="COA link"
                hint="A web address starting with https://"
                error={errorFor("coa_url")}
              >
                <Input
                  id="lab-coa_url"
                  size="small"
                  type="url"
                  value={form.coa_url}
                  placeholder="https://"
                  onChange={(e) => set("coa_url", e.target.value)}
                />
              </Field>
            </div>
          </section>
        </Drawer.Body>
        <Drawer.Footer>
          <Drawer.Close asChild>
            <Button variant="secondary" size="small">
              Cancel
            </Button>
          </Drawer.Close>
          <Button
            size="small"
            isLoading={save.isPending}
            disabled={!dirty}
            onClick={() => {
              setIssues([])
              setTopError(null)
              save.mutate(patch)
            }}
          >
            Save
          </Button>
        </Drawer.Footer>
      </Drawer.Content>
      <CoaReaderModal
        product={product}
        open={reading}
        onOpenChange={setReading}
        onApplied={(saved) => {
          onSaved?.(saved)
          onOpenChange(false)
        }}
      />
    </Drawer>
  )
}
