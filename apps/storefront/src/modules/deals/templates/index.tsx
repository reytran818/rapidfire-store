import type { DealView } from "@lib/data/deals"
import Sticker from "@modules/common/icons/sticker"
import ActionButton from "@modules/design/components/action-button"
import { ArrowRightIcon } from "@modules/design/components/icons/arrow-right-icon"
import Panel from "@modules/design/components/panel"
import SectionHeading from "@modules/design/components/section-heading"
import type { DealBuilderSlots } from "@modules/deals/components/deal-builder"
import DealCard from "@modules/deals/components/deal-card"
import { dealCategoryName, dealInstruction } from "@modules/deals/components/presentation"
import StaticProductPhoto, { getProductPhotoAttributes } from "@modules/products/components/product-photo/static"

const builderSlots: DealBuilderSlots = {
  heading: <SectionHeading as="h3" title="Choose your products" />,
  skeleton: (
    <>
      <p role="status" className="sr-only">Loading products...</p>
      <ul className="rf-deal-v2-products" aria-hidden="true">
        {[0, 1].map((index) => (
          <Panel as="li" key={index} className="rf-deal-v2-product">
            <span className="rf-deal-v2-photo bg-panel-raised" />
            <span className="min-h-4 w-3/4 bg-panel-raised" />
            <span className="col-span-2 min-h-11 w-36 justify-self-end bg-panel-raised" />
          </Panel>
        ))}
      </ul>
    </>
  ),
  categoryNote: (
    <p className="text-note text-fg-muted">This deal is limited to one product category. Pick everything from the same one.</p>
  ),
  unavailable: (
    <p className="border-t border-hairline py-4 text-note text-fg-muted" data-testid="deal-no-products">
      Nothing is in stock for this bundle size right now.
    </p>
  ),
  sortOptions: (
    <>
      <option value="name">Name</option>
      <option value="price-asc">Price: low to high</option>
      <option value="price-desc">Price: high to low</option>
    </>
  ),
  nextIcon: <ArrowRightIcon size={18} />,
  receiptIcon: <Sticker shape="receipt" size={18} />,
  boltIcon: <Sticker shape="bolt" size={16} />,
}

// Suppress only a whole selection instruction. Extra sentences or qualifications stay staff-owned.
const selectionText = (text: string) => {
  const numbers = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"]
  return text.trim().toLowerCase()
    .replace(/^(select|choose|pick)\b/, "pick")
    .replace(/\b(zero|one|two|three|four|five|six|seven|eight|nine|ten)\b/g, (word) => String(numbers.indexOf(word)))
    .replace(/[.!]+$/, "")
    .replace(/\s+/g, " ")
    .replace(/^pick any /, "pick ")
    .replace(/(\d)\s+(g|oz)\b/g, "$1$2")
    .replace(/,? 1 unit each$/, "")
}

export default function DealsTemplate({
  countryCode,
  deals,
  leadPhotos,
}: {
  countryCode: string
  deals: DealView[]
  leadPhotos: string[]
}) {
  const previews = leadPhotos.flatMap((src) => {
    const photo = getProductPhotoAttributes(src, { fill: true, sizes: "(min-width: 1024px) 16vw, 26vw" })
    return photo ? [{ key: src, photo }] : []
  })
  return (
    <div className="rf-deals-v2" data-testid="deals-page">
      <header className="bg-band text-white" data-hero data-rf-accent="hero">
        <div className="content-container rf-deal-v2-masthead py-8 desktop:py-12">
          <div className="grid gap-3">
            <h1 className="font-display text-display font-bold">Deals.</h1>
            <p className="text-prose">Choose a bundle. Make it yours.</p>
          </div>
          {deals.length > 0 && (
            <p className="rf-deal-v2-count">
              <strong className="font-display text-section-title font-bold tabular-nums">{deals.length}</strong>
              <span className="text-note">{deals.length === 1 ? "bundle" : "bundles"}</span>
            </p>
          )}
        </div>
      </header>
      <div className="content-container py-8 desktop:py-12">
        {deals.length === 0 ? (
          <div
            className="grid justify-items-start gap-4 border-t border-hairline py-8 desktop:py-12"
            data-rf-accent="empty"
            data-testid="deals-empty"
          >
            <Sticker shape="bolt" size={20} />
            <h2 className="font-display text-section-title font-bold">
              No deals available right now.
            </h2>
            <ActionButton href="/store" size="lg">Browse products</ActionButton>
          </div>
        ) : (
          <ul className="rf-deal-v2-cards">
            {deals.map((deal, index) => {
              const categories = deal.category_handles.map(dealCategoryName).join(" / ")
              const instruction = dealInstruction(deal)
              const description = deal.description?.trim()
              const showDescription = description && (!instruction || selectionText(description) !== selectionText(instruction))
              return (
                <li key={deal.id} id={deal.id} className="min-w-0">
                  <Panel as="article" data-testid="deal-card" data-deal-id={deal.id}>
                    <DealCard
                      deal={deal}
                      countryCode={countryCode}
                      slots={builderSlots}
                      photos={index === 0 && previews.length > 0 ? (
                        <div className="rf-deal-v2-photos" aria-hidden="true">
                          {previews.map(({ key, photo }, photoIndex) => (
                            <StaticProductPhoto
                              key={key}
                              attributes={photo}
                              priority={photoIndex === 0}
                              className="relative block aspect-square min-w-0"
                            />
                          ))}
                        </div>
                      ) : null}
                      details={
                        <div className="rf-deal-v2-details">
                          {categories && <p className="rf-deal-v2-category font-display text-chip font-bold uppercase tracking-wide">{categories}</p>}
                          <h2 className="font-display text-section-title font-bold [overflow-wrap:anywhere]">{deal.title}</h2>
                          {instruction && <p className="text-prose">{instruction}</p>}
                          {showDescription && <p className="rf-deal-v2-description text-prose">{description}</p>}
                          {deal.max_per_strain > 0 && (
                            <p className="rf-deal-v2-description text-note">Up to {deal.max_per_strain} per strain</p>
                          )}
                        </div>
                      }
                      sizes={
                        <ul className="rf-deal-v2-sizes flex flex-wrap gap-2" aria-label="Bundle sizes">
                          {deal.variations.map((variation) => (
                            <li key={variation.index} className="rounded-chip border border-hairline px-2 py-1 text-note">
                              {variation.label}
                            </li>
                          ))}
                        </ul>
                      }
                      buildAccent={
                        <span className="ml-auto flex items-center gap-3">
                          <Sticker shape="bolt" size={16} />
                          {builderSlots.nextIcon}
                        </span>
                      }
                    />
                  </Panel>
                </li>
              )
            })}
          </ul>
        )}
        <p className="mt-8 text-note text-fg-muted">
          Bundle prices are set when you add the bundle to your cart and are
          never above the regular prices of the items. One product category per
          bundle. Subject to availability. 21+ only.
        </p>
      </div>
    </div>
  )
}
