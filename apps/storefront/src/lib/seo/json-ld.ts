import { SITE_NAME, absoluteUrl, siteOrigin } from "./site"

// schema.org JSON-LD builders. Pure functions returning plain objects, unit tested; <JsonLd> in
// modules/seo/json-ld.tsx serialises them.
//
// Honesty rules (CLAUDE.md "SEO"):
//  - Offer.price is the CHARGED price (Medusa calculated_price via CatalogVariant.price), never the struck-through
//    regular price, never variant.metadata.sale_price.
//  - AggregateRating and Review exist only for APPROVED reviews (the caller passes only those).
//  - No rating, health, potency or effect claim is ever invented; no licence, address or hours (none are on file).
//  - Nothing about a pixel or verification tag lives here.

type Json = Record<string, unknown>

export const jsonLdString = (data: unknown): string =>
  // `<` is escaped so a value can never close the script element; U+2028/2029 are escaped for old parsers.
  JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(new RegExp("\\u2028", "g"), "\\u2028")
    .replace(new RegExp("\\u2029", "g"), "\\u2029")

export type ContactPointInput = { telephone?: string | null; email?: string | null }

export function organizationLd(input: { origin?: string; logoPath?: string; contact?: ContactPointInput } = {}): Json {
  const origin = input.origin ?? siteOrigin()
  const contact = input.contact
  const point: Json | null =
    contact && (contact.telephone || contact.email)
      ? {
          "@type": "ContactPoint",
          contactType: "customer support",
          ...(contact.telephone ? { telephone: contact.telephone } : {}),
          ...(contact.email ? { email: contact.email } : {}),
        }
      : null
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": `${origin}/#organization`,
    name: SITE_NAME,
    url: origin,
    logo: absoluteUrl(input.logoPath ?? "/pwa/apple-touch-icon.png", origin),
    ...(point ? { contactPoint: [point] } : {}),
  }
}

export function websiteLd(input: { origin?: string } = {}): Json {
  const origin = input.origin ?? siteOrigin()
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": `${origin}/#website`,
    name: SITE_NAME,
    url: origin,
    publisher: { "@id": `${origin}/#organization` },
  }
}

export type Crumb = { name: string; path: string }

export function breadcrumbLd(crumbs: Crumb[], origin: string = siteOrigin()): Json {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: crumbs.map((c, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: c.name,
      item: absoluteUrl(c.path, origin),
    })),
  }
}

export type LdVariant = {
  id: string
  label: string
  /** Medusa calculated (charged) price, major units. */
  price: number
  purchasable: boolean
}

export type LdReview = {
  rating: number
  title: string | null
  body: string
  display_name: string
  created_at: string
}

export type ProductLdInput = {
  /** Site path of the product page with the country segment. */
  path: string
  name: string
  description: string | null
  images: string[]
  brand: string | null
  category: string | null
  currency: string
  variants: LdVariant[]
  /** Approved reviews only. `count` and `average` come from the approved set. */
  reviews?: { count: number; average: number | null; items: LdReview[] } | null
  origin?: string
}

const money = (n: number) => (Math.round(n * 100) / 100).toFixed(2)

export function productLd(input: ProductLdInput): Json {
  const origin = input.origin ?? siteOrigin()
  const url = absoluteUrl(input.path, origin)
  const currency = input.currency.toUpperCase()
  const offers = input.variants
    .filter((v) => Number.isFinite(v.price) && v.price >= 0)
    .map((v) => ({
      "@type": "Offer",
      url: input.variants.length > 1 ? `${url}?v_id=${encodeURIComponent(v.id)}` : url,
      name: v.label || undefined,
      sku: v.id,
      price: money(v.price),
      priceCurrency: currency,
      availability: v.purchasable ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
      itemCondition: "https://schema.org/NewCondition",
    }))
  const reviews = input.reviews && input.reviews.count > 0 && input.reviews.average !== null ? input.reviews : null
  return {
    "@context": "https://schema.org",
    "@type": "Product",
    "@id": `${url}#product`,
    name: input.name,
    url,
    ...(input.description ? { description: input.description } : {}),
    ...(input.images.length ? { image: input.images.map((i) => (i.startsWith("http") ? i : absoluteUrl(i, origin))) } : {}),
    ...(input.brand ? { brand: { "@type": "Brand", name: input.brand } } : {}),
    ...(input.category ? { category: input.category } : {}),
    ...(offers.length === 1 ? { offers: offers[0] } : offers.length > 1 ? { offers } : {}),
    ...(reviews
      ? {
          aggregateRating: {
            "@type": "AggregateRating",
            ratingValue: reviews.average,
            reviewCount: reviews.count,
            bestRating: 5,
            worstRating: 1,
          },
          review: reviews.items.slice(0, 5).map((r) => ({
            "@type": "Review",
            author: { "@type": "Person", name: r.display_name },
            datePublished: r.created_at.slice(0, 10),
            reviewRating: { "@type": "Rating", ratingValue: r.rating, bestRating: 5, worstRating: 1 },
            ...(r.title ? { name: r.title } : {}),
            reviewBody: r.body,
          })),
        }
      : {}),
  }
}

export type FaqLdEntry = { question: string; answer: string }

/** FAQPage for answered questions only; the caller never passes a placeholder. */
export function faqLd(entries: FaqLdEntry[]): Json | null {
  const answered = entries.filter((e) => e.question.trim() && e.answer.trim())
  if (!answered.length) return null
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: answered.map((e) => ({
      "@type": "Question",
      name: e.question,
      acceptedAnswer: { "@type": "Answer", text: e.answer },
    })),
  }
}
