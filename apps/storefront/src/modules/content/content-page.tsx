import type { Section } from "@lib/content/placeholder"
import Blocks from "./blocks"

/** Hero plus a plain text column of titled sections (spec 3.16), with a jump list when there are several. */
export default function ContentPage({
  title,
  intro,
  sections,
  children,
  editorialSplit = false,
}: {
  title: string
  intro?: string
  sections: Section[]
  children?: React.ReactNode
  editorialSplit?: boolean
}) {
  const hasJumpNav = sections.length > 4
  return (
    <div className="original-content overflow-x-clip">
      <div className={editorialSplit ? "content-container rf-ux-content-split desktop:grid desktop:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]" : "content-container"}>
        <header className="rf-ux-content-heading relative isolate grid content-start gap-4 py-8 text-white desktop:py-12" data-rf-accent="hero">
          <div aria-hidden="true" className="w-11 border-t-2 border-hairline-strong" />
          <h1 className="text-balance font-display text-display font-bold">{title}</h1>
          {intro && <p className="max-w-prose text-prose">{intro}</p>}
        </header>
        <div className={editorialSplit ? "min-w-0 py-8 desktop:py-12 desktop:pl-8" : "min-w-0 py-8 desktop:py-12"}>
          <div className={hasJumpNav ? "grid items-start gap-8 text-prose desktop:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]" : "text-prose"}>
            {hasJumpNav && (
              <nav aria-label="On this page" className="original-content-jump min-w-0 max-w-[65ch] rounded-panel border border-hairline bg-panel p-4 small:p-6">
                <p className="mb-2 font-display font-bold">On this page</p>
                <ul className="grid gap-x-6 gap-y-1 small:grid-cols-2 desktop:grid-cols-1">
                  {sections.map((s) => (
                    <li key={s.id}>
                      <a href={`#${s.id}`} className="inline-flex min-h-11 items-center text-fg underline underline-offset-4">
                        {s.heading}
                      </a>
                    </li>
                  ))}
                </ul>
              </nav>
            )}
            <div className="flex min-w-0 flex-col gap-8">
              {sections.map((s) => (
                <section key={s.id} id={s.id} aria-labelledby={`${s.id}-h`} className="original-content-section flex max-w-[65ch] scroll-mt-[calc(var(--rf-header-measured,var(--rf-header-h))+1rem)] flex-col gap-3">
                  <h2 id={`${s.id}-h`} className="font-display text-section-title font-bold">
                    {s.heading}
                  </h2>
                  <Blocks blocks={s.blocks} />
                </section>
              ))}
              {children}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
