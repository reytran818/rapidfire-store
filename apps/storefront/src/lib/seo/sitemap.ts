import { absoluteUrl, siteOrigin } from "./site"

// sitemap.xml entries: catalog, brands, categories and public content pages. Private routes never appear.

export type SitemapEntry = {
  url: string
  lastModified?: string
  changeFrequency?: "daily" | "weekly" | "monthly"
  priority?: number
}

export type SitemapInput = {
  country: string
  origin?: string
  products: { handle: string }[]
  brands: { slug: string }[]
  categories: { handle: string; tiers: { slug: string }[] }[]
  /** Public content pages that are ready (no placeholder text): "/about", "/help" ... without the country segment. */
  contentPaths: string[]
}

const enc = (s: string) => encodeURIComponent(s)

export function buildSitemap(input: SitemapInput): SitemapEntry[] {
  const origin = input.origin ?? siteOrigin()
  const base = `/${input.country}`
  const u = (path: string) => absoluteUrl(`${base}${path}`, origin)
  const entries: SitemapEntry[] = [
    { url: u(""), changeFrequency: "daily", priority: 1 },
    { url: u("/store"), changeFrequency: "daily", priority: 0.9 },
    { url: u("/brands"), changeFrequency: "weekly", priority: 0.7 },
  ]
  for (const c of input.categories) {
    entries.push({ url: u(`/categories/${c.handle}`), changeFrequency: "daily", priority: 0.8 })
    // No `?tier=` entries: the category page is one static copy for everybody and canonicalises every filter to itself.
  }
  for (const b of input.brands) {
    entries.push({ url: u(`/brands/${enc(b.slug)}`), changeFrequency: "weekly", priority: 0.6 })
  }
  for (const p of input.products) {
    entries.push({ url: u(`/products/${enc(p.handle)}`), changeFrequency: "daily", priority: 0.7 })
  }
  for (const path of input.contentPaths) {
    entries.push({ url: u(path), changeFrequency: "monthly", priority: 0.4 })
  }
  return entries
}
