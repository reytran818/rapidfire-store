import { CheckCircleSolid, ExclamationCircle } from "@medusajs/icons"
import { Button, Text } from "@medusajs/ui"
import type { ChecklistItem } from "./api"

type Props = {
  items: ChecklistItem[]
  onReviewWarnings?: () => void
  reviewing?: boolean
}

// What staff must still do before a draft made by the listing assistant is
// published. Publishing is the normal status change on the product page.
export const PublishChecklist = ({ items, onReviewWarnings, reviewing }: Props) => (
  <ul className="flex flex-col gap-y-2" aria-label="Before publishing">
    {items.map((item) => (
      <li key={item.key} className="flex items-start gap-x-3">
        {item.done ? (
          <CheckCircleSolid className="text-ui-fg-interactive mt-0.5 shrink-0" aria-hidden />
        ) : (
          <ExclamationCircle className="text-ui-fg-subtle mt-0.5 shrink-0" aria-hidden />
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          <Text size="small" weight="plus">
            {item.label}
            <span className="sr-only">{item.done ? " (done)" : " (to do)"}</span>
          </Text>
          <Text size="small" className="text-ui-fg-subtle">
            {item.detail}
          </Text>
        </div>
        {item.link && !item.done && (
          <a className="text-ui-fg-interactive shrink-0 text-sm underline" href={item.link.href}>
            {item.link.label}
          </a>
        )}
        {item.key === "warnings" && !item.done && onReviewWarnings && (
          <Button size="small" variant="secondary" onClick={onReviewWarnings} isLoading={reviewing}>
            Mark reviewed
          </Button>
        )}
      </li>
    ))}
  </ul>
)
