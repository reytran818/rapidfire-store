import { clsx as clx } from "clsx"
import { HTMLAttributes } from "react"

/** Only the badges a product can earn (productBadges below); every product card ships this map. */
export type BadgeTone = "featured" | "rare" | "deal"

type BadgeProps = HTMLAttributes<HTMLSpanElement> & { tone: BadgeTone }

// Fills come from the original Rapid Fire theme; text is the dark badge-fg
// token (4.5:1 or better on every fill).
const tones: Record<BadgeTone, string> = {
  featured: "bg-badge-featured text-badge-fg",
  rare: "bg-badge-rare text-badge-fg",
  deal: "bg-badge-deal text-badge-fg",
}

/** Small filled label: Featured, Limited, Rare, Deal. */
export default function Badge({
  tone,
  className,
  children,
  ...props
}: BadgeProps) {
  return (
    <span
      className={clx(
        "inline-flex min-h-5 items-center rounded-chip px-1.5 font-sans text-micro font-semibold uppercase tracking-[0.08em]",
        tones[tone],
        className
      )}
      {...props}
    >
      {children}
    </span>
  )
}

/** Which badges a product earns, in display order. */
export const productBadges = (p: {
  onSale: boolean
  featured: boolean
  tier: string | null
}): { tone: BadgeTone; label: string }[] => {
  const out: { tone: BadgeTone; label: string }[] = []
  // No scarcity badge: the imported `limited` flag is not tied to stock (product-marketing-context).
  if (p.onSale) out.push({ tone: "deal", label: "Deal" })
  if (p.tier && p.tier.toLowerCase().includes("rare"))
    out.push({ tone: "rare", label: "Rare" })
  if (p.featured) out.push({ tone: "featured", label: "Featured" })
  return out
}
