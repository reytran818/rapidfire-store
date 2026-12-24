import { XMark } from "@medusajs/icons"
import { Badge, Input } from "@medusajs/ui"
import { useId, useState } from "react"
import { humanTerm } from "../../lib/lab-format"

type Props = {
  value: string[]
  onChange: (next: string[]) => void
  suggestions: string[]
  placeholder: string
  id?: string
}

const slug = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_")

// A list of words: type one and press Enter (or comma). Suggestions come from
// the standard vocabulary but any word is accepted; the server normalises it.
export const TagInput = ({ value, onChange, suggestions, placeholder, id }: Props) => {
  const [draft, setDraft] = useState("")
  const listId = useId()

  const add = (raw: string) => {
    const parts = raw
      .split(/[;,|\n]/)
      .map((part) => part.trim())
      .filter(Boolean)
    if (!parts.length) {
      return
    }
    const next = [...value]
    for (const part of parts) {
      if (!next.some((existing) => slug(existing) === slug(part))) {
        next.push(part)
      }
    }
    onChange(next)
    setDraft("")
  }

  return (
    <div className="flex flex-col gap-y-2">
      <Input
        id={id}
        size="small"
        value={draft}
        placeholder={placeholder}
        list={listId}
        onChange={(event) => {
          const text = event.target.value
          if (/[;,]$/.test(text)) {
            add(text)
          } else {
            setDraft(text)
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault()
            add(draft)
          } else if (event.key === "Backspace" && !draft && value.length) {
            onChange(value.slice(0, -1))
          }
        }}
        onBlur={() => add(draft)}
      />
      <datalist id={listId}>
        {suggestions.map((s) => (
          <option key={s} value={humanTerm(s)} />
        ))}
      </datalist>
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {value.map((term) => (
            <Badge key={term} size="small" color="blue" className="gap-x-1">
              {humanTerm(term)}
              <button
                type="button"
                className="text-ui-fg-muted hover:text-ui-fg-base"
                aria-label={`Remove ${humanTerm(term)}`}
                onClick={() => onChange(value.filter((t) => t !== term))}
              >
                <XMark />
              </button>
            </Badge>
          ))}
        </div>
      )}
    </div>
  )
}
