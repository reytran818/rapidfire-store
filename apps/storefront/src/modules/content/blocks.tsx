import type { Block } from "@lib/content/placeholder"
import LocalizedClientLink from "@modules/common/components/localized-client-link"

/** Renders content blocks. A placeholder is a loud, visible box: the owner (or counsel) must replace it. */
export default function Blocks({ blocks }: { blocks: Block[] }) {
  return (
    <>
      {blocks.map((b, i) => {
        switch (b.kind) {
          case "p":
            return (
              <p key={i} className="text-prose">
                {b.text}
              </p>
            )
          case "list":
            return (
              <ul key={i} className="flex list-disc flex-col gap-1.5 pl-5 text-prose">
                {b.items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            )
          case "link":
            return (
              <p key={i} className="text-prose">
                <LocalizedClientLink href={b.href} className="inline-flex min-h-11 items-center font-bold text-fg underline underline-offset-4">
                  {b.label}
                </LocalizedClientLink>
              </p>
            )
          case "placeholder":
            return (
              <div
                key={i}
                data-testid="placeholder-block"
                className="rounded-tile border border-dashed border-hairline-strong bg-panel p-4 text-prose"
              >
                <p className="font-mono text-micro font-bold uppercase text-fg">PLACEHOLDER</p>
                <p className="mt-1 text-fg-muted">{b.note}</p>
              </div>
            )
        }
      })}
    </>
  )
}
