import type { FaqGroup } from "@lib/content/faq"
import Blocks from "./blocks"

/** FAQ as native disclosure elements: no JavaScript, keyboard and screen-reader friendly. */
export default function FaqList({ groups }: { groups: FaqGroup[] }) {
  return (
    <div className="original-faq grid items-start gap-8 desktop:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
      {groups.map((g) => (
        <section
          key={g.id}
          aria-labelledby={`faq-${g.id}`}
          className={g.id === "help" ? "grid min-w-0 gap-3 desktop:col-start-2 desktop:row-start-1" : "grid min-w-0 gap-3 desktop:col-start-1"}
        >
          <h2 id={`faq-${g.id}`} className="font-display text-section-title font-bold">
            {g.heading}
          </h2>
          <div className="flex flex-col divide-y divide-hairline border-y border-hairline">
            {g.items.map((item) => (
              <details key={item.id} id={item.id} className="group scroll-mt-[calc(var(--rf-header-measured,var(--rf-header-h))+1rem)]">
                <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-4 px-4 py-3 small:px-6 font-display text-prose font-bold [&::-webkit-details-marker]:hidden">
                  <span className="min-w-0 [overflow-wrap:anywhere]">{item.question}</span>
                  <span aria-hidden className="shrink-0 font-mono text-fg-muted group-open:hidden">
                    +
                  </span>
                  <span aria-hidden className="hidden shrink-0 font-mono text-fg-muted group-open:inline">
                    -
                  </span>
                </summary>
                <div className="flex max-w-[65ch] flex-col gap-3 px-4 pb-4 small:px-6">
                  <Blocks blocks={item.blocks} />
                </div>
              </details>
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}
