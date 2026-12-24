import { Heading, Text } from "@medusajs/ui"
import { Link } from "react-router-dom"
import { type SectionGroup } from "../../lib/nav-model"

const CARD =
  "bg-ui-bg-base shadow-elevation-card-rest hover:bg-ui-bg-base-hover focus-visible:shadow-borders-focus flex min-h-[4.5rem] flex-col justify-center gap-y-1 rounded-lg px-4 py-3 outline-none transition-fcolors"

/** Large cards to a section's pages. Wraps at any width; labels never truncate. */
export const PageCards = ({ group, headingLevel = "h2" }: { group: SectionGroup; headingLevel?: "h1" | "h2" | "h3" }) => (
  <section aria-labelledby={`sec-${group.id}`} className="flex flex-col gap-y-3">
    <div className="flex flex-col gap-y-0.5">
      <Heading level={headingLevel} id={`sec-${group.id}`}>{group.label}</Heading>
      <Text size="small" leading="compact" className="text-ui-fg-subtle">{group.blurb}</Text>
    </div>
    <ul className="grid list-none gap-3 p-0" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(15rem, 1fr))" }}>
      {group.pages.map((p) => (
        <li key={p.id} className="m-0">
          <Link to={p.path} className={`${CARD} h-full`}>
            <span className="text-ui-fg-base txt-compact-medium-plus">{p.label}</span>
            <span className="text-ui-fg-subtle txt-compact-small">{p.description}</span>
          </Link>
        </li>
      ))}
    </ul>
  </section>
)
