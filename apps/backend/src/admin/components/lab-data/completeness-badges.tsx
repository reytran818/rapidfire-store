import { Badge, Text } from "@medusajs/ui"
import type { Completeness } from "../../lib/lab-types"

const ITEMS: Array<{ key: keyof Completeness["checks"]; label: string }> = [
  { key: "potency", label: "THC/CBD" },
  { key: "effects", label: "Effects" },
  { key: "terpenes", label: "Terpenes" },
  { key: "coa", label: "COA" },
]

export const CompletenessBadges = ({ completeness }: { completeness: Completeness }) => {
  if (!completeness.applicable) {
    return (
      <Text size="small" className="text-ui-fg-muted">
        Not needed for this category
      </Text>
    )
  }
  return (
    <div className="flex flex-wrap items-center gap-1" aria-label={`Lab data ${completeness.score}% complete`}>
      {ITEMS.map(({ key, label }) => {
        const done = completeness.checks[key]
        return (
          <Badge
            key={key}
            size="2xsmall"
            color={done ? "green" : "grey"}
            title={done ? `${label}: entered` : `${label}: missing`}
          >
            <span aria-hidden="true">{done ? "✓ " : ""}</span>
            {label}
            <span className="sr-only">{done ? " entered" : " missing"}</span>
          </Badge>
        )
      })}
    </div>
  )
}
