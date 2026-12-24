import { getCatalogMeta } from "@lib/data/catalog"
import { breadcrumbLd } from "@lib/seo/json-ld"
import { toDetailProduct } from "@lib/util/product-detail"
import { ProductWithStrain } from "@lib/util/strain"
import { HttpTypes } from "@medusajs/types"
import ProductDetail from "@modules/products/components/product-detail"
import ProductReviews from "@modules/reviews/product-reviews"
import JsonLd from "@modules/seo/json-ld"
import RelatedProducts from "@modules/products/components/related-products"
import AlsoBoughtSection from "@modules/personal/also-bought-section"
import RecentlyViewedSection from "@modules/personal/recently-viewed-section"
import { notFound } from "next/navigation"
import React, { Suspense } from "react"

type ProductTemplateProps = {
  product: ProductWithStrain
  region: HttpTypes.StoreRegion
  countryCode: string
  initialVariantId?: string
}

const ProductTemplate: React.FC<ProductTemplateProps> = async ({
  product,
  region,
  countryCode,
  initialVariantId,
}) => {
  if (!product || !product.id) {
    return notFound()
  }

  const meta = await getCatalogMeta()
  const detail = toDetailProduct(
    product as ProductWithStrain & {
      categories?: HttpTypes.StoreProductCategory[] | null
    },
    meta.brandNames,
    region.currency_code
  )

  const path = `/${countryCode}/products/${product.handle}`

  return (
    <>
      <JsonLd
        data={breadcrumbLd([
          { name: "Menu", path: `/${countryCode}` },
          ...(detail.category ? [{ name: detail.category.name, path: `/${countryCode}/categories/${detail.category.handle}` }] : []),
          { name: detail.title, path },
        ])}
      />
      <div className="rf-product-page content-container pt-5">
        <ProductDetail
          product={detail}
          mode="page"
          orderingDisabled={process.env.NEXT_PUBLIC_DEMO_MODE === "true"}
          initialVariantId={initialVariantId}
        />
      </div>

      {/* Approved reviews and the Product JSON-LD: streamed, with a short timeout, so the backend never blocks the page. */}
      <Suspense fallback={null}>
        <ProductReviews productId={product.id} path={path} detail={detail} />
      </Suspense>

      <div className="mt-section-gap" data-testid="related-products-container">
        <Suspense fallback={null}>
          <AlsoBoughtSection productId={product.id} />
        </Suspense>
        <Suspense fallback={null}>
          <RelatedProducts
            product={product}
            countryCode={countryCode}
            strain={detail.strain}
            brandSlug={detail.brandSlug}
          />
        </Suspense>
        <RecentlyViewedSection excludeId={product.id} />
      </div>
    </>
  )
}

export default ProductTemplate
