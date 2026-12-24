import type { CardItem } from "@lib/data/catalog"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import ProductRail from "../product-rail"

type MenuSectionProps = {
  title: string
  subtitle: string
  /** Storefront path of the full list. */
  href: string
  /** Total products in the full list (the rail shows a slice). */
  count: number
  items: CardItem[]
  priority?: boolean
  eager?: boolean
  /** h2 on the menu; h3 where a page title already is an h2. */
  as?: "h2" | "h3"
  /** "tier": the category page's header (spaced capitals, the count in magenta brackets, the description beside it). */
  variant?: "section" | "tier"
}

/**
 * One carousel section of the original layout: a big bold title, "VIEW ALL --- N" at the right, an optional
 * sentence under the title, then the rail with its pill dots and "Swipe left or right" hint. The "tier" variant is
 * the category page's header: a spaced uppercase title, the count in magenta and the tier description beside them.
 */
export default function MenuSection({
  title,
  subtitle,
  href,
  count,
  items,
  priority,
  eager = priority,
  as: Heading = "h2",
  variant = "section",
}: MenuSectionProps) {
  if (items.length === 0) return null
  const id = `menu-${href.replace(/\W+/g, "-")}`

  return (
    <section
      aria-labelledby={id}
      className="content-container mb-[var(--rf-section-mb)] mt-[var(--rf-section-mt)]"
      data-variant={variant}
      data-testid="menu-section"
    >
      {variant === "tier" ? (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-1">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-5 gap-y-2">
            <Heading
              id={id}
              className="rf-catalog-tier-heading font-display text-[1.125rem] font-semibold uppercase tracking-[0.2em] small:text-[1.25rem]"
            >
              {title}
            </Heading>
            <span
              className="flex items-center gap-1 font-display text-body font-bold text-price-pink"
              data-testid="tier-count"
            >
              <span aria-hidden className="text-[1.75rem] font-extralight leading-none text-hairline-strong">
                (
              </span>
              <span className="tabular-nums">{count}</span>
              <span aria-hidden className="text-[1.75rem] font-extralight leading-none text-hairline-strong">
                )
              </span>
            </span>
            {subtitle && (
              <p className="min-w-0 max-w-[40rem] flex-1 basis-60 text-section-sub font-medium text-fg-muted">
                {subtitle}
              </p>
            )}
          </div>
          <LocalizedClientLink
            href={href}
            aria-label={`View all ${count} ${title} products`}
            className="flex min-h-11 shrink-0 items-center rounded-btn font-display text-body font-medium uppercase tracking-[0.2em] text-fg hover:underline"
            data-testid="menu-section-link"
          >
            View all
          </LocalizedClientLink>
        </div>
      ) : (
        <>
          <div className="mb-4 flex items-end justify-between gap-4">
            <Heading id={id} className="min-w-0 font-display text-display font-semibold">
              {title}
            </Heading>
            <LocalizedClientLink
              href={href}
              aria-label={`View all ${count} ${title} products`}
              className="flex min-h-11 shrink-0 items-center gap-3 rounded-btn py-1 font-display text-body font-medium uppercase tracking-[0.2em] text-fg hover:underline"
              data-testid="menu-section-link"
            >
              <span>View all</span>{" "}
              <span aria-hidden className="hidden h-px w-12 bg-hairline-strong small:block" />{" "}
              <span>{count}</span>
            </LocalizedClientLink>
          </div>
          {subtitle && (
            <p className="-mt-2 mb-4 max-w-[992px] text-section-sub text-fg-muted">{subtitle}</p>
          )}
        </>
      )}
      <ProductRail items={items} label={title} priority={priority} eager={eager} />
    </section>
  )
}
