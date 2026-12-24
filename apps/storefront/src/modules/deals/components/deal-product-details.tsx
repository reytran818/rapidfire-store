import type { BuilderProduct } from "@lib/data/deals"
import StaticProductPhoto, { getProductPhotoAttributes } from "@modules/products/components/product-photo/static"
import { brandLabel } from "./presentation"

/** Render the read-only part of a product row with the catalog response. */
export function dealProductDetails(
  product: BuilderProduct,
  unitLabel: string,
  brandNames: Record<string, string>
) {
  const photo = getProductPhotoAttributes(product.thumbnail, { width: 96, height: 96 })
  return (
    <>
      <span className="rf-deal-v2-photo">
        {photo ? (
          <StaticProductPhoto attributes={photo} imageClassName="p-2" />
        ) : (
          <span className="m-auto text-center text-chip text-fg-muted">No image</span>
        )}
      </span>
      <div className="min-w-0 [overflow-wrap:anywhere]">
        {product.brands.length > 0 && (
          <p className="font-display text-chip font-bold uppercase tracking-wide text-fg-muted">
            {product.brands.map((slug) => brandLabel(slug, brandNames)).join(" / ")}
          </p>
        )}
        <p className="font-display text-body font-bold leading-tight">{product.title}</p>
        <p className="mt-1 text-note text-fg-muted">{unitLabel} · Priced in bundle</p>
      </div>
    </>
  )
}
