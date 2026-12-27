import {
  CatalogItem,
  listHomeCatalog,
  listCategoriesWithCounts,
} from "@lib/data/catalog"
import { CATEGORY_SUBTITLES, orderCategories } from "@lib/util/categories"
import { VIEWS } from "@lib/util/catalog-filters"
import PersonalRails from "./personal-rails"
import ShopByFeeling from "@modules/home/components/shop-by-feeling"
import BrandStrip from "@modules/home/components/brand-strip"
import HomeHero from "@modules/home/components/home-hero"
import WhyRapidFire from "@modules/home/components/why-rapid-fire"
import MenuSection from "@modules/products/components/menu-section"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import Sticker from "@modules/common/icons/sticker"
import { ArrowRightIcon } from "@modules/design/components/icons"
import { listDeals } from "@lib/data/deals-public"
import { selectHomeSlides } from "@lib/content/home-slides"

const RAIL_SIZE = 16

const inStock = (items: CatalogItem[]) => items.filter((i) => !i.soldOut)

/**
 * Home: editorial opening and format index, discovery card and brand grid, then stacked carousels
 * (Sale, categories, new arrivals; empty sections are skipped) and personal rails.
 */
export default async function Menu({ countryCode }: { countryCode: string }) {
  const [{ items, summary }, categories, deals] = await Promise.all([
    listHomeCatalog(countryCode),
    listCategoriesWithCounts(countryCode),
    listDeals(),
  ])
  // This page is one copy for every shopper (edge cached): nothing here reads who is asking. Signed-in rails load after
  // hydration through the shell (HomeRails); returning guests get theirs from the recently viewed list, further down
  // the page so nothing shifts above the fold.

  const byId = new Map(items.map((item) => [item.id, item]))
  const rail = (key: string) => summary.rails.find((r) => r.key === key)
  const railItems = (key: string) => inStock((rail(key)?.ids ?? []).flatMap((id) => byId.get(id) ? [byId.get(id)!] : []))
  const orderedCategories = orderCategories(categories)
  const formats = orderedCategories.filter((category) => category.count > 0)

  const sections: {
    key: string
    title: string
    subtitle: string
    href: string
    list: CatalogItem[]
    count: number
  }[] = [
    {
      key: "sale",
      title: VIEWS.sale.title,
      subtitle: "Pick a size to check its price.",
      href: "/store?view=sale",
      list: railItems("sale"),
      count: rail("sale")?.count ?? 0,
    },
    ...orderedCategories.map((c) => ({
      key: c.handle,
      title: c.name,
      subtitle: CATEGORY_SUBTITLES[c.handle] ?? c.description ?? "",
      href: `/categories/${c.handle}`,
      list: railItems(`category:${c.handle}`),
      count: c.count,
    })),
    {
      key: "new",
      title: "New on the menu",
      subtitle: "Start here for the latest arrivals.",
      href: "/store?view=new",
      list: railItems("new"),
      count: rail("new")?.count ?? 0,
    },
  ].filter((s) => s.list.length > 0)

  return (
    <div className="rf-home" data-testid="menu">
      <HomeHero slides={selectHomeSlides(summary.brands, deals.length > 0)} />
      {formats.length > 0 && (
        <section aria-labelledby="home-formats-title" data-rf-accent="section">
          <div className="bg-brand text-black">
            <div className="content-container flex items-center justify-between gap-4 py-6">
              <h2 id="home-formats-title" className="font-display text-section-title font-bold tracking-tight">
                What are you looking for?
              </h2>
              <Sticker shape="bolt" size={20} />
            </div>
          </div>
          <nav aria-label="Product categories">
            <ul className="content-container grid grid-cols-2 desktop:grid-cols-4">
              {formats.map((category) => (
                <li key={category.id} className="min-w-0 border-b border-r border-hairline even:border-r-0 desktop:even:border-r desktop:[&:nth-child(4n)]:border-r-0">
                  <LocalizedClientLink
                    href={`/categories/${category.handle}`}
                    prefetch={false}
                    className="flex min-h-11 items-center justify-between gap-3 break-words p-3 font-display text-body font-bold hover:text-action-text desktop:p-6"
                  >
                    <span className="min-w-0">{category.name}</span>
                    <ArrowRightIcon size={18} aria-hidden className="shrink-0" />
                  </LocalizedClientLink>
                </li>
              ))}
            </ul>
          </nav>
        </section>
      )}
      <ShopByFeeling summary={summary.feelings} />
      <BrandStrip summary={summary.brands} />
      <WhyRapidFire />
      {sections.map((s) => (
        <MenuSection
          key={s.key}
          title={s.title}
          subtitle={s.subtitle}
          href={s.href}
          count={s.count}
          items={s.list.slice(0, RAIL_SIZE)}
          priority={false} /* the hero picture is the LCP image */
          eager={false} /* every home rail is below the hero, so none is worth an early fetch */
        />
      ))}
      <PersonalRails />
    </div>
  )
}
