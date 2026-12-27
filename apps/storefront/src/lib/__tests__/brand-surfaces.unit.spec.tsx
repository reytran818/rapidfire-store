import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import BrandStrip from "@modules/home/components/brand-strip"
import BrandsPage from "../../app/[countryCode]/(main)/brands/page"
import BrandPage from "../../app/[countryCode]/(main)/brands/[slug]/page"

const listBrands = jest.fn()

jest.mock("next/image", () => ({
  __esModule: true,
  // Stands in for the optimiser URL that next/image renders (the real component needs the app's single React copy).
  default: ({ src, alt, ...props }: React.ImgHTMLAttributes<HTMLImageElement>) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img {...props} alt={alt} src={`/_next/image?url=${encodeURIComponent(String(src))}&w=384&q=75`} />
  ),
}))

jest.mock("@modules/common/components/localized-client-link", () => ({
  __esModule: true,
  default: (props: React.AnchorHTMLAttributes<HTMLAnchorElement>) => <a {...props} />,
}))
jest.mock("@lib/data/catalog", () => ({
  getCatalogSummary: async () => ({ brands: await listBrands() }),
  getCatalogMeta: async () => ({ brandNames: { "710-labs": "710 Labs", blem: "Blem", "jungle-boys": "Jungle Boys" } }),
}))
jest.mock("@lib/data/brands", () => ({
  listBrands: (...args: unknown[]) => listBrands(...args),
}))
beforeEach(() => {
  listBrands.mockResolvedValue([
    { slug: "710-labs", name: "710 Labs", count: 2 },
    { slug: "blem", name: "Blem", count: 1 },
    { slug: "jungle-boys", name: "Jungle Boys", count: 1 },
  ])
})
jest.mock("@lib/data/catalog-query", () => ({
  queryListingPage: async () => ({}),
  listingForPage: async () => ({}),
  listingRobots: async () => ({}),
  scopedCatalog: async () => [{ category: { handle: "flower", name: "Flower" } }],
}))
jest.mock("@modules/store/components/catalog-browser", () => ({ __esModule: true, default: () => null }))
jest.mock("@modules/skeletons/templates/skeleton-listing", () => ({ __esModule: true, default: () => null }))

function brandLink(html: string, slug: string) {
  return html.match(new RegExp(`<a href="/brands/${slug}"[^>]*>.*?</a>`))?.[0] ?? ""
}

function expectBrandLinkContent(html: string) {
  const logo = brandLink(html, "710-labs")
  expect(logo).toContain('alt=""')
  expect(logo).toContain(">710 Labs</span>")
  expect(logo).toContain(">2 products</span>")
  expect(logo).not.toContain("aria-label=")

  const wordmark = brandLink(html, "jungle-boys")
  expect(wordmark).toContain(">Jungle Boys</span>")
  expect(wordmark).toContain(">1 product</span>")
  expect(wordmark).not.toContain("aria-label=")
}

it("uses logos and named links on the home strip while retaining missing-logo wordmarks", async () => {
  const html = renderToStaticMarkup(await BrandStrip({ summary: [
    { slug: "710-labs", available: 2 }, { slug: "blem", available: 1 },
    { slug: "jungle-boys", available: 1 },
  ] }))
  expectBrandLinkContent(html)
  expect(html).toContain("%2Fbrand-logos%2Fblem.webp")
  expect(brandLink(html, "blem")).toContain(">Blem</span>")
  expect(html).not.toMatch(/<a[^>]*rf-brand-card[^>]*aria-label=|<a[^>]*aria-label=[^>]*rf-brand-card/)
  expect(html).toContain(">Jungle Boys</span>")
  expect(html).not.toContain("/brand-logos/jungle-boys")
})

it("keeps brand identity on every clickable wall tile even when a mapped image cannot load", async () => {
  const html = renderToStaticMarkup(await BrandsPage({ params: Promise.resolve({ countryCode: "us" }) }))
  expectBrandLinkContent(html)
  expect(html).toContain("Browse by letter")
  expect(brandLink(html, "blem")).toContain(">Blem</span>")
  expect(html).toContain("%2Fbrand-logos%2Fblem.webp")
  expect(html).not.toMatch(/<a[^>]*rf-brand-card[^>]*aria-label=|<a[^>]*aria-label=[^>]*rf-brand-card/)
  expect(html).not.toContain("/brand-logos/jungle-boys")
})

it("keeps the desktop preview compact: logos only where a logo exists, one name per brand otherwise", async () => {
  const html = renderToStaticMarkup(await BrandsPage({ params: Promise.resolve({ countryCode: "us" }) }))
  const preview = html.match(/<div class="rf-brand-preview"[^>]*>.*?<\/div>(?=<\/div><\/section>)/)?.[0] ?? ""
  expect(preview).not.toBe("")
  expect(preview).not.toContain(">710 Labs</span>")
  expect(preview).not.toContain(">Blem</span>")
  expect(preview).toContain(">Jungle Boys</span>")
  expect(html.match(/>710 Labs<\/span>/g)).toHaveLength(1)
})

it("loads only the first phone row of grid logos eagerly: a production trace names a grid logo as the LCP image", async () => {
  const html = renderToStaticMarkup(await BrandsPage({ params: Promise.resolve({ countryCode: "us" }) }))
  const preview = html.match(/<div class="rf-brand-preview"[^>]*>.*?<\/div>(?=<\/div><\/section>)/)?.[0] ?? ""
  const previewImages = preview.match(/<img\b[^>]*>/g) ?? []
  expect(previewImages.length).toBeGreaterThan(0)
  for (const img of previewImages) expect(img).toContain('loading="lazy"')
  const grid = html.slice(html.indexOf('class="rf-brand-grid'))
  const tiles = grid.match(/<li\b.*?<\/li>/g) ?? []
  // Letter order puts "#" (710 Labs) last: Blem and Jungle Boys are the first row; Jungle Boys has no logo file.
  expect(tiles.map((tile) => tile.match(/href="\/brands\/([^"]+)"/)?.[1])).toEqual(["blem", "jungle-boys", "710-labs"])
  expect(tiles[0]).toContain('loading="eager"')
  expect(tiles[1]).not.toContain("<img")
  expect(tiles[2]).toContain('loading="lazy"')
  // React's server renderer preloads an eager image; only the first-row logo may be preloaded, never at high priority.
  expect(html).not.toContain("fetchpriority")
  expect(html.match(/<link rel="preload"[^>]*>/g)).toEqual([expect.stringContaining("blem.webp")])
})

it("offers browse recovery without an empty alphabet when no brands are active", async () => {
  listBrands.mockResolvedValue([{ slug: "blem", name: "Blem", count: 0 }])
  const html = renderToStaticMarkup(await BrandsPage({ params: Promise.resolve({ countryCode: "us" }) }))
  expect(html).toMatch(/href="\/store"[^>]*>Shop all/)
  expect(html).toContain("No brands listed.")
  expect(html).not.toContain("Browse by letter")
  expect(html).not.toContain('aria-label="Jump to letter"')
  expect(html).not.toContain('data-testid="brand-tile"')
})

it("shows a logo on a dark header chip and preserves a missing-logo header initial", async () => {
  const withLogo = renderToStaticMarkup(await BrandPage({ params: Promise.resolve({ countryCode: "us", slug: "blem" }) }))
  expect(withLogo).toContain('alt=""')
  expect(withLogo).toMatch(/<h1[^>]*>Blem<\/h1>/)
  // The header logo is the static file itself, loaded at once over the brand initial (brand-avatar.tsx).
  expect(withLogo).toContain('src="/brand-logos/blem.webp?v=2"')
  expect(withLogo).toContain('loading="eager"')
  expect(withLogo).toMatch(/data-brand-avatar-fallback[^>]*>B<\/span>/)
  expect(withLogo).toContain("bg-band")
  const withoutLogo = renderToStaticMarkup(await BrandPage({ params: Promise.resolve({ countryCode: "us", slug: "jungle-boys" }) }))
  expect(withoutLogo).toContain('<span aria-hidden="true">J</span>')
  expect(withoutLogo).not.toContain("/brand-logos/")
})

it("gives home and brand wall tiles one shared card that inverts only in light mode", async () => {
  const fs = jest.requireActual<typeof import("fs")>("fs")
  const path = jest.requireActual<typeof import("path")>("path")
  const home = renderToStaticMarkup(await BrandStrip({ summary: [{ slug: "blem", available: 1 }] }))
  const wall = renderToStaticMarkup(await BrandsPage({ params: Promise.resolve({ countryCode: "us" }) }))
  expect(home).toContain("rf-brand-card")
  expect(wall).toContain("rf-brand-card")
  const css = fs.readFileSync(path.join(__dirname, "../../styles/original/catalog.css"), "utf8")
  // Light is the plain rule (no attribute, no device query); dark only under the explicit choice.
  expect(css).toMatch(/\n\.rf-brand-card img\s*\{\s*filter: invert\(1\)/)
  expect(css).toMatch(/:root\[data-theme="dark"\] \.rf-brand-card img\s*\{\s*filter: none/)
  expect(home).not.toMatch(/bg-band|text-white/)
  expect(wall).not.toMatch(/rf-brand-card[^"]*(bg-band|text-white)/)
})

it("caps the identity overlap at half the banner height, so enlarged text cannot lift it above the banner", async () => {
  const html = renderToStaticMarkup(await BrandPage({ params: Promise.resolve({ countryCode: "us", slug: "blem" }) }))
  const banner = html.match(/<div data-brand-banner="true" class="([^"]*)"/)?.[1] ?? ""
  const section = html.match(/<section aria-labelledby="brand-name" class="([^"]*)"/)?.[1] ?? ""
  // Banner: 8:3 on phones (height = 3/8 of its width), 9:2 from the small breakpoint (2/9), never wider than the content.
  expect(banner).toContain("aspect-[8/3]")
  expect(banner).toContain("small:aspect-[9/2]")
  expect(banner).toContain("max-w-content")
  // A percentage margin resolves against the page width, so it scales with the banner rather than with the text size.
  // Half of 3/8 is 0.1875 and half of 2/9 is 0.1111; the rem cap keeps the original pull on wide screens.
  expect(section).not.toMatch(/(^|\s)-mt-\d/)
  expect(section).toContain("mt-[max(-5rem,calc(min(100%,var(--rf-content-max))*-0.1875))]")
  expect(section).toContain("small:mt-[max(-5rem,calc(min(100%,var(--rf-content-max))*-0.1111))]")
})
