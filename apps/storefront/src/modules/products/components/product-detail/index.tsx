"use client"

import { useBag } from "@lib/context/bag-context"
import { formatPrice } from "@lib/util/format-price"
import { SIZE_LABEL_CLASS } from "@lib/util/size-label-class"
import { DetailProduct } from "@lib/util/product-detail"
import AddToBagButton from "@modules/bag/components/add-to-bag-button"
import BackInStockButton from "@modules/products/components/back-in-stock"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import MeasuredBlock from "@modules/layout/components/measured-block"
import { ChipBolt } from "@modules/common/icons/sticker"
import { clsx as clx } from "clsx"
import Badge from "@modules/design/components/badge"
import SpecChip from "@modules/design/components/spec-chip"
import StatTile from "@modules/design/components/stat-tile"
import StrainLabel from "@modules/design/components/strain-label"
import { CloseIcon, PlusIcon, TagIcon } from "@modules/design/components/icons"
import { productBadges } from "@modules/design/components/badge"
import { recordRecentlyViewed } from "@lib/data/recently-viewed"
import { track } from "@lib/tracking/track"
import dynamic from "next/dynamic"
import { useParams } from "next/navigation"
import { productShareUrl, shareProduct } from "./share"
import { ShareIcon } from "@modules/design/components/icons/share-icon"
import ProductPhoto from "@modules/products/components/product-photo"
import { type ElementType, useEffect, useId, useMemo, useState } from "react"

const AlsoBoughtClient = dynamic(
  () => import("@modules/personal/also-bought-client"),
  { ssr: false },
)

type ProductDetailProps = {
  product: DetailProduct
  /** modal = inside the product overlay, page = the /products/[handle] page. */
  mode: "modal" | "page"
  initialVariantId?: string
  /** Closes the modal (modal mode only). */
  onClose?: () => void
  /** The modal's bar at the bottom (modal mode only). The modal brings it along: the page must not download it. */
  Bar?: ElementType
  /** Presentation gate for a demo host. Never enables or bypasses ordering. */
  orderingDisabled?: boolean
}

const Section = ({
  id,
  title,
  children,
}: {
  id: string
  title: string
  children: React.ReactNode
}) => (
  <section aria-labelledby={id} className="flex flex-col gap-2">
    <h3 id={id} className="font-display text-product-name font-bold">
      {title}
    </h3>
    {children}
  </section>
)

/**
 * Product detail, shared by the modal and the page (spec 3.7). Desktop is two
 * columns: square gallery left, product information right. The same
 * information follows the gallery on phones, with a sticky cart action below.
 */
export default function ProductDetail({
  product,
  mode,
  initialVariantId,
  onClose,
  Bar = "div",
  orderingDisabled = false,
}: ProductDetailProps) {
  const demoNoteId = useId()
  const bag = useBag()
  const { countryCode } = useParams() as { countryCode: string }
  const [shareMessage, setShareMessage] = useState("")
  const [shareOrigin, setShareOrigin] = useState("")
  const Heading = mode === "modal" ? "h2" : "h1"

  // Pre-select the popular size when it can be bought, else the first in stock.
  const firstBuyable =
    product.variants.find((v) => v.popular && v.purchasable) ??
    product.variants.find((v) => v.purchasable)
  const [variantId, setVariantId] = useState<string | undefined>(
    product.variants.find((v) => v.id === initialVariantId)?.id ??
      (firstBuyable ?? product.variants[0])?.id,
  )
  const [imageIndex, setImageIndex] = useState(0)
  // The page is static (one copy for everybody), so a `?v_id=` link is applied here, right after hydration.
  useEffect(() => {
    if (mode !== "page" || initialVariantId) return
    const wanted = new URLSearchParams(window.location.search).get("v_id")
    if (wanted && product.variants.some((v) => v.id === wanted))
      setVariantId(wanted)
    // Read once per product page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [product.id])

  useEffect(() => {
    // Record this view (moves it to the front of "Take another look"), but not
    // while the page is only being prerendered by Speculation Rules.
    if ((document as Document & { prerendering?: boolean }).prerendering) {
      const onActivate = () => recordRecentlyViewed(product.id)
      document.addEventListener("prerenderingchange", onActivate, {
        once: true,
      })
      return () =>
        document.removeEventListener("prerenderingchange", onActivate)
    }
    recordRecentlyViewed(product.id)
  }, [product.id])
  useEffect(() => {
    // One product view per product shown (not while a page is only being prerendered).
    const report = () => {
      const first =
        product.variants.find((v) => v.id === variantId) ?? product.variants[0]
      track({
        type: "product_view",
        item: {
          productId: product.id,
          title: product.title,
          price: first?.price ?? null,
        },
        currency: product.currency,
      })
    }
    if ((document as Document & { prerendering?: boolean }).prerendering) {
      document.addEventListener("prerenderingchange", report, { once: true })
      return () => document.removeEventListener("prerenderingchange", report)
    }
    report()
    // Reported once per product; the selected size does not make a new view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [product.id])
  const [justAdded, setJustAdded] = useState(false)

  const variant = product.variants.find((v) => v.id === variantId)
  const inBag = variant ? bag.quantityOf(variant.id) : 0

  const pills = useMemo(() => {
    const seen = new Set<string>()
    return [...product.terpenes, ...product.flavors].filter((p) =>
      seen.has(p) ? false : (seen.add(p), true),
    )
  }, [product.terpenes, product.flavors])
  const pillsHeading = "Terpenes and flavor"

  const image = product.images[imageIndex] ?? product.images[0]

  const select = (id: string) => {
    setVariantId(id)
    setJustAdded(false)
    if (mode === "page") {
      const params = new URLSearchParams(window.location.search)
      params.set("v_id", id)
      window.history.replaceState(null, "", `?${params.toString()}`)
    }
  }

  const priceLabel = variant
    ? formatPrice(variant.price, product.currency)
    : null
  const details = [
    product.tierLabel ? { label: "Listed as", value: product.tierLabel } : null,
    product.subcategory ? { label: "Product type", value: product.subcategory } : null,
    product.lineage ? { label: "Lineage", value: product.lineage } : null,
  ].filter((d): d is { label: string; value: string } => d !== null)

  const cta = (height: "pdp" | "bar") => (
    <div className="flex flex-col gap-2">
      <div>
        {orderingDisabled ? (
          <button
            type="button"
            disabled
            aria-describedby={`${demoNoteId}-${height}`}
            data-testid="add-product-button"
            className="rf-product-demo-action"
          >
            <span>Add to cart</span>
            <PlusIcon size={24} />
          </button>
        ) : <AddToBagButton
          variant={variant}
          currency={product.currency}
          productTitle={product.title}
          thumbnail={image?.url ?? null}
          height={height}
          onAdded={() => setJustAdded(true)}
        />}
      </div>
      {orderingDisabled && (
        <p id={`${demoNoteId}-${height}`} className="text-note text-fg-muted">
          Ordering is off right now.
        </p>
      )}
      {!orderingDisabled && variant && !variant.purchasable && (
        <BackInStockButton
          key={variant.id}
          variantId={variant.id}
          sizeLabel={variant.label}
        />
      )}
      {variant?.originalPrice && (
        <p className="flex items-center gap-1.5 text-body text-action-text">
          <TagIcon size={16} />
          On sale, was {formatPrice(variant.originalPrice, product.currency)}
        </p>
      )}
      <p className="sr-only" role="status">
        {justAdded && inBag > 0 ? `${product.title} added to your cart` : ""}
      </p>
    </div>
  )

  const topbar = (
    <div className="rf-product-topbar">
      <nav aria-label="Breadcrumb" className="rf-product-breadcrumb">
        <LocalizedClientLink href="/">Shop</LocalizedClientLink>
        {product.category && (
          <>
            <span aria-hidden className="rf-product-separator">/</span>
            <LocalizedClientLink
              href={`/categories/${product.category.handle}`}
            >
              {product.category.name}
            </LocalizedClientLink>
          </>
        )}
        <span aria-hidden className="rf-product-separator">/</span>
        <span aria-current="page">{product.title}</span>
      </nav>
      <button
        type="button"
        className="rf-product-share rf-product-utility"
        aria-label="Share link"
        onClick={async () => {
          const result = await shareProduct({
            origin: window.location.origin,
            countryCode,
            handle: product.handle,
            variantId,
            title: product.title,
            navigator,
          })
          setShareOrigin(result === "unavailable" ? window.location.origin : "")
          setShareMessage(
            result === "copied"
              ? "Product link copied."
              : result === "unavailable"
                ? "Sharing didn’t work. Copy the link below."
                : "",
          )
        }}
      >
        <ShareIcon size={20} />
        <span className="rf-product-share-label">Share link</span>
      </button>
      <p
        className={
          shareMessage
            ? "rf-product-share-message text-note text-fg-muted"
            : "sr-only"
        }
        role="status"
      >
        {shareMessage}
      </p>
      {shareOrigin && (
        <textarea
          aria-label="Product link to copy"
          readOnly
          rows={3}
          className="w-full min-w-0 select-text rounded-btn border border-hairline bg-canvas p-2 text-body text-fg"
          value={productShareUrl({ origin: shareOrigin, countryCode, handle: product.handle, variantId })}
          onFocus={(event) => event.currentTarget.select()}
        />
      )}
    </div>
  )

  const body = (
    <div
      className={clx(
        "rf-product-grid",
        mode === "modal" ? "rf-product-grid-modal" : "rf-product-grid-page",
      )}
      data-testid="product-container"
    >
      <div
        className={clx(
          "rf-product-gallery flex min-w-0 flex-col",
          mode === "modal" && "rf-product-gallery-modal",
        )}
      >
        <div
          data-pdp-image
          className="relative aspect-square w-full overflow-hidden bg-panel-sunken"
        >
          {image ? (
            <ProductPhoto
              key={image.id}
              src={image.url}
              alt={image.alt ?? product.title}
              priority
              fetchPriority="high"
              sizes={
                mode === "page"
                  ? "(max-width: 767px) calc(100vw - 16px), (max-width: 1279px) calc(52.4vw - 17px), 654px"
                  : "(max-width: 767px) calc(100vw - 32px), (max-width: 1439px) calc(52.4vw - 50px), 704px"
              }
              naturalSize={image.naturalSize}
            />
          ) : (
            <div className="flex h-full items-center justify-center text-micro uppercase text-fg-muted">
              No image
            </div>
          )}
        </div>
        {product.images.length > 1 && (
          <ul
            className="mt-2 flex gap-2 overflow-x-auto no-scrollbar"
            aria-label="Product images"
          >
            {product.images.map((img, i) => (
              <li key={img.id} className="shrink-0">
                <button
                  type="button"
                  onClick={() => setImageIndex(i)}
                  aria-label={`Show image ${i + 1} of ${product.images.length}`}
                  aria-current={i === imageIndex}
                  className={clx(
                    "relative block size-14 overflow-hidden rounded-btn bg-panel-sunken border-2",
                    i === imageIndex ? "border-fg" : "border-transparent",
                  )}
                >
                  <ProductPhoto
                    src={img.url}
                    alt=""
                    sizes="56px"
                    className="p-1"
                  />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div
        className={clx(
          "rf-product-info flex min-w-0 flex-col gap-4",
          mode === "page" && "rf-product-info-page",
        )}
      >
        {product.category && (
          <div className="rf-product-eyebrow">
            <span>{product.category.name}</span>
            <StrainLabel strain={product.strain} />
          </div>
        )}
        <div className="rf-product-heading flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            {!product.category && <StrainLabel strain={product.strain} />}
            {productBadges(product).map((b) => (
              <Badge key={b.label} tone={b.tone}>
                {b.label}
              </Badge>
            ))}
          </div>
          {product.brands.length > 0 && (
            <p className="rf-product-brands text-body">
              {product.brands.map((b, i) => (
                <span key={b.slug}>
                  {i > 0 && ", "}
                  <LocalizedClientLink
                    href={`/brands/${b.slug}`}
                    className="inline-flex min-h-11 items-center underline underline-offset-4 hover:no-underline"
                    data-testid="product-brand-link"
                  >
                    {b.name}
                  </LocalizedClientLink>
                </span>
              ))}
            </p>
          )}
          <Heading
            className="mt-1 text-balance font-display text-3xl font-normal small:text-4xl"
            data-testid="product-title"
          >
            {product.title}
          </Heading>
          {product.subtitle && (
            <p
              className="text-body text-fg-muted"
              data-testid="product-subtitle"
            >
              {product.subtitle}
            </p>
          )}
        </div>

        <div className="rf-product-purchase">
          <div className="rf-product-price flex flex-wrap items-baseline gap-x-3 gap-y-1">
            {priceLabel ? (
              <>
                <span
                  className="font-display text-product-price font-normal"
                  data-testid="product-price"
                  data-value={variant?.price}
                >
                  {priceLabel}
                </span>
                {variant?.originalPrice && (
                  <span
                    className="text-body text-fg-muted line-through"
                    data-testid="original-product-price"
                  >
                    {formatPrice(variant.originalPrice, product.currency)}
                  </span>
                )}
              </>
            ) : (
              <span className="text-body text-fg-muted">Unavailable</span>
            )}
          </div>

          {product.variants.length > 0 && (
            <fieldset
              className="rf-product-options"
              data-testid="product-options"
            >
              <legend className="sr-only">Pick your size</legend>
              <div className="flex flex-wrap gap-0.5 bg-band p-1">
                {product.variants.map((v) => {
                  return (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => select(v.id)}
                      disabled={!v.purchasable}
                      aria-pressed={v.id === variantId}
                      data-testid="option-button"
                      className="rf-product-size"
                    >
                      <span
                        className={clx("rf-product-size-label", SIZE_LABEL_CLASS)}
                      >
                        {v.label}
                      </span>
                      {v.popular && v.purchasable && (
                        <>
                          <ChipBolt />
                          <span className="sr-only"> (popular)</span>
                        </>
                      )}
                      <span className="rf-product-size-price">
                        {v.purchasable ? (
                          <>
                            {formatPrice(v.price, product.currency)}
                            {v.originalPrice && (
                              <span className="ml-1 line-through">
                                {formatPrice(v.originalPrice, product.currency)}
                              </span>
                            )}
                          </>
                        ) : (
                          "Sold out"
                        )}
                      </span>
                    </button>
                  )
                })}
              </div>
              {product.comparisons && (
                <div className="rf-size-comparison">
                  {Object.values(product.comparisons).map(line => (
                    <span key={line} aria-hidden="true" className="invisible">{line}</span>
                  ))}
                  <span role="status">
                    {variantId && !product.variants.some(v => bag.quantityOf(v.id)) && product.comparisons[variantId]}
                  </span>
                </div>
              )}
            </fieldset>
          )}
        </div>

        <div className="rf-product-desktop-actions">{cta("pdp")}</div>

        {product.description && (
          <p
            className="whitespace-pre-line text-prose"
            data-testid="product-description"
          >
            {product.description}
          </p>
        )}

        {product.productType && (
          <p className="text-body italic" data-testid="product-type">
            {product.productType}
            {product.metaLine ? ` · ${product.metaLine}` : ""}
          </p>
        )}

        {details.length > 0 && (
          <dl
            className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-body"
            data-testid="product-details"
          >
            {details.map((d) => (
              <div key={d.label} className="contents">
                <dt className="text-fg-muted">{d.label}</dt>
                <dd>{d.value}</dd>
              </div>
            ))}
          </dl>
        )}

        {product.stats.length > 0 && (
          <div data-testid="lab-stats">
            <div className="flex flex-wrap gap-5">
              {product.stats.map((stat) => (
                <StatTile
                  key={stat.label}
                  label={stat.label}
                  value={stat.value}
                />
              ))}
            </div>
            <p className="mt-1 text-note text-fg-muted">
              *Amounts are averages, individual items may vary.
            </p>
          </div>
        )}

        {(product.lab.coaUrl || product.lab.labName) && (
          <p className="text-body text-fg-muted" data-testid="lab-info">
            {product.lab.labName && (
              <>
                Tested by {product.lab.labName}
                {product.lab.testedAt ? ` on ${product.lab.testedAt}` : ""}
                .{" "}
              </>
            )}
            {product.lab.coaUrl && (
              <a
                href={product.lab.coaUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="font-bold text-fg underline underline-offset-4"
              >
                Lab results (COA)
              </a>
            )}
          </p>
        )}

        {product.effects.length > 0 && (
          <Section id={`feelings-${product.id}`} title="How it may feel">
            <ul className="flex flex-wrap gap-4" data-testid="feelings-list">
              {product.effects.map((feeling) => (
                <li key={feeling}>
                  <SpecChip value={feeling} tone="black" size="md" />
                </li>
              ))}
            </ul>
            {product.effectsSource === "ai_suggested" && (
              <p
                className="mt-3 text-sm text-fg-muted"
                data-testid="feelings-note"
              >
                Typical for this strain type. Not lab tested.
              </p>
            )}
          </Section>
        )}

        {pills.length > 0 && (
          <Section id={`pills-${product.id}`} title={pillsHeading}>
            <ul
              className="flex flex-wrap gap-4"
              data-testid="terpenes-flavor-list"
            >
              {pills.map((p) => (
                <li key={p}>
                  <SpecChip value={p} tone="black" size="md" />
                </li>
              ))}
            </ul>
          </Section>
        )}

        {product.potencyProfile && (
          <Section id={`experience-${product.id}`} title="Experience">
            <p
              className="whitespace-pre-line text-prose"
              data-testid="potency-profile"
            >
              {product.potencyProfile}
            </p>
          </Section>
        )}

        {product.consumption && (
          <Section id={`consumption-${product.id}`} title="Consumption">
            <p
              className="whitespace-pre-line text-prose"
              data-testid="consumption"
            >
              {product.consumption}
            </p>
          </Section>
        )}

        {mode === "modal" && <AlsoBoughtClient productId={product.id} />}
      </div>
    </div>
  )

  const footer = mode === "page" ? (
    // Measured, so that toasts and notices sit above it (--rf-bottom-dock).
    <MeasuredBlock
      name="--rf-product-bar-measured"
      className="rf-product-sticky rf-product-footer sticky z-pdp-bar -mx-2 bg-canvas px-2 pb-4 pt-2 small:bottom-0 small:hidden"
    >
      {cta("bar")}
    </MeasuredBlock>
  ) : (
    <Bar className="rf-product-sticky z-pdp-bar shrink-0 bg-panel px-4 pb-4 pt-2 small:hidden">
      {cta("bar")}
    </Bar>
  )

  if (mode === "modal") {
    return (
      <>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain no-scrollbar">
          {/* Zero-height sticky wrapper keeps the close button visible while scrolling (spec 3.7). */}
          <div className="sticky top-0 z-pdp-close h-0">
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              data-testid="product-modal-close"
              className="rf-product-utility rf-product-close absolute"
            >
              <CloseIcon size={20} />
            </button>
          </div>
          <div className="rf-product-modal-content">
            {topbar}
            {body}
          </div>
        </div>
        {footer}
      </>
    )
  }
  return (
    <>
      {topbar}
      {body}
      {footer}
    </>
  )
}
