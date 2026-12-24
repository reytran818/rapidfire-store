import type { BundleMeta } from "@lib/util/bundle-line"
import Sticker from "@modules/common/icons/sticker"

export default function BundleLabel({ bundle }: { bundle: BundleMeta }) {
  return (
    <p
      className="mt-1 inline-flex max-w-full items-start gap-2 rounded-chip border border-hairline px-2 py-1 text-note font-semibold text-fg-muted"
      data-testid="cart-item-bundle"
    >
      <span className="shrink-0"><Sticker shape="receipt" size={14} /></span>
      <span className="min-w-0 [overflow-wrap:anywhere]">
        Bundle: {bundle.deal_title ?? "Deal"}
        {bundle.variation_label ? ` (${bundle.variation_label})` : ""}
      </span>
    </p>
  )
}
