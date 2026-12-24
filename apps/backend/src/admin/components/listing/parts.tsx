import { ExclamationCircle, InformationCircle, Spinner } from "@medusajs/icons"
import { Alert, Badge, Text } from "@medusajs/ui"
import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react"
import {
  PHOTO_ACCEPT,
  type Fact,
  type LabSuggestion,
  type PhotoWarning,
  type Violation,
} from "./api"

export const AI_DISABLED_TEXT = "Set ANTHROPIC_API_KEY to enable"

// The server's message always starts with the same instruction, so only the
// fixed text is shown.
export const DisabledNotice = () => (
  <Alert variant="info">
    <span className="font-medium">{AI_DISABLED_TEXT}.</span> The listing assistant is off; products can still be created
    and edited by hand as usual, and unsaved drafts below can still be reviewed and saved.
  </Alert>
)

type DropzoneProps = {
  multiple?: boolean
  disabled?: boolean
  title: string
  hint: string
  onFiles: (files: File[]) => void
}

// Drag-and-drop target for product photos. Keyboard: focus it and press
// Enter or Space to open the file picker.
export const PhotoDropzone = ({ multiple = true, disabled = false, title, hint, onFiles }: DropzoneProps) => {
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const take = (list: FileList | null | undefined) => {
    const files = Array.from(list ?? [])
    if (files.length && !disabled) onFiles(multiple ? files : files.slice(0, 1))
  }
  return (
    <div
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled}
      aria-label={`${title}. ${hint}`}
      className={`flex flex-col items-center gap-y-2 rounded-lg border-2 border-dashed px-6 py-10 text-center transition-colors ${
        disabled
          ? "border-ui-border-base bg-ui-bg-disabled cursor-not-allowed opacity-60"
          : dragging
            ? "border-ui-border-interactive bg-ui-bg-highlight cursor-pointer"
            : "border-ui-border-strong bg-ui-bg-subtle cursor-pointer"
      }`}
      onClick={() => !disabled && inputRef.current?.click()}
      onKeyDown={(e) => {
        if (!disabled && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault()
          inputRef.current?.click()
        }
      }}
      onDragOver={(e) => {
        e.preventDefault()
        if (!disabled) setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e: DragEvent<HTMLDivElement>) => {
        e.preventDefault()
        setDragging(false)
        take(e.dataTransfer.files)
      }}
    >
      <Text weight="plus">{title}</Text>
      <Text size="small" className="text-ui-fg-subtle">
        {hint}
      </Text>
      <input
        ref={inputRef}
        type="file"
        accept={PHOTO_ACCEPT}
        multiple={multiple}
        className="sr-only"
        tabIndex={-1}
        data-testid="listing-photo-input"
        onChange={(e) => {
          take(e.target.files)
          e.target.value = ""
        }}
      />
    </div>
  )
}

export const ConfidenceBadge = ({ value }: { value: number }) => {
  const pct = Math.round(value * 100)
  const color = value >= 0.9 ? "green" : value >= 0.7 ? "orange" : "red"
  return (
    <Badge size="2xsmall" color={color} title={`Confidence ${pct}%`}>
      {pct}%
    </Badge>
  )
}

const MESSAGES = [
  "Reading the packaging. This usually takes under a minute.",
  "Writing the description from what the label says.",
  "Checking the copy against the California rules.",
]

export function useProgressMessage(active: boolean): string {
  const [index, setIndex] = useState(0)
  useEffect(() => {
    if (!active) {
      setIndex(0)
      return
    }
    const timer = setInterval(() => setIndex((i) => Math.min(i + 1, MESSAGES.length - 1)), 15_000)
    return () => clearInterval(timer)
  }, [active])
  return MESSAGES[index]
}

export const ProgressStatus = ({ message, detail }: { message: string; detail?: string }) => (
  <div className="flex flex-col items-center gap-y-3 py-12" role="status" aria-live="polite">
    <Spinner className="text-ui-fg-interactive animate-spin" />
    <Text>{message}</Text>
    <Text size="small" className="text-ui-fg-subtle">
      {detail ?? "Nothing is saved until you review the draft."}
    </Text>
  </div>
)

export const Section = ({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) => (
  <section className="flex flex-col gap-y-3" aria-label={title}>
    <div className="flex items-center justify-between gap-x-2">
      <Text weight="plus" size="large">
        {title}
      </Text>
      {aside}
    </div>
    {children}
  </section>
)

export const FactsTable = ({ facts }: { facts: Fact[] }) =>
  facts.length ? (
    <div className="divide-y rounded-lg border">
      {facts.map((fact) => (
        <div key={fact.key} className="grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-3 px-4 py-2">
          <Text size="small" className="text-ui-fg-subtle">
            {fact.label}
          </Text>
          <Text size="small" className="break-words">
            {fact.value}
            {fact.image ? <span className="text-ui-fg-muted"> (photo {fact.image})</span> : null}
          </Text>
          {fact.key === "universal_symbol" || fact.key === "government_warning" ? <span /> : <ConfidenceBadge value={fact.confidence} />}
        </div>
      ))}
    </div>
  ) : (
    <Text size="small" className="text-ui-fg-subtle">
      Nothing could be read from the label.
    </Text>
  )

export const WarningsList = ({ warnings }: { warnings: PhotoWarning[] }) => {
  if (!warnings.length) {
    return (
      <Text size="small" className="text-ui-fg-subtle">
        No compliance warnings on the photos.
      </Text>
    )
  }
  return (
    <ul className="flex flex-col gap-y-2">
      {warnings.map((w, i) => (
        <li key={`${w.code}-${i}`} className="flex items-start gap-x-2">
          {w.severity === "warning" ? (
            <ExclamationCircle className="text-ui-fg-error mt-0.5 shrink-0" />
          ) : (
            <InformationCircle className="text-ui-fg-subtle mt-0.5 shrink-0" />
          )}
          <Text size="small">
            {w.message}
            {w.image ? <span className="text-ui-fg-muted"> (photo {w.image})</span> : null}
          </Text>
        </li>
      ))}
    </ul>
  )
}

export const LabSuggestions = ({ items }: { items: LabSuggestion[] }) =>
  items.length ? (
    <div className="flex flex-col gap-y-2">
      <Alert variant="warning">
        Printed on the package, not a lab result. These values are never saved by the assistant; confirm them from the
        certificate of analysis on the Lab data page.
      </Alert>
      <div className="divide-y rounded-lg border">
        {items.map((s, i) => (
          <div key={i} className="flex items-center justify-between gap-x-3 px-4 py-2">
            <Text size="small">
              {s.label || "Potency"}: {s.as_printed} {s.unit}
              <span className="text-ui-fg-muted"> ({s.basis.replace(/_/g, " ")}{s.image ? `, photo ${s.image}` : ""})</span>
            </Text>
            <div className="flex items-center gap-x-2">
              <Badge size="2xsmall" color="orange">
                package label, unverified
              </Badge>
              <ConfidenceBadge value={s.confidence} />
            </div>
          </div>
        ))}
      </div>
    </div>
  ) : null

export const ViolationList = ({ items }: { items: Violation[] }) =>
  items.length ? (
    <ul className="flex flex-col gap-y-1" aria-live="polite">
      {items.map((v, i) => (
        <li key={i}>
          <Text size="small" className={v.severity === "block" ? "text-ui-fg-error" : "text-ui-fg-subtle"}>
            {v.severity === "block" ? "Not allowed" : "Check"}: "{v.match}"{v.field ? ` in ${v.field.replace("alt_text:", "alt text ")}` : ""}. {v.message}
          </Text>
        </li>
      ))}
    </ul>
  ) : null

export function wordCount(text: string): number {
  return text.trim() ? text.trim().split(/\s+/).length : 0
}
