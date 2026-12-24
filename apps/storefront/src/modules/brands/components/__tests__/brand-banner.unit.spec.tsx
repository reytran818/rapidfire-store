import { renderToStaticMarkup } from "react-dom/server"
import BrandBanner from "../brand-banner"
import { getAutoBrandBanner } from "@lib/content/brand-banners"

// The exact band every brand page rendered before banner art (main at d19922b1).
const PLAIN_BAND =
  '<div class="bg-band" data-rf-accent="hero" aria-hidden="true"><div data-brand-banner="true" class="relative mx-auto aspect-[8/3] max-w-content overflow-hidden small:aspect-[9/2]"></div></div>'

const originalDemo = process.env.NEXT_PUBLIC_DEMO_MODE
afterEach(() => {
  if (originalDemo === undefined) delete process.env.NEXT_PUBLIC_DEMO_MODE
  else process.env.NEXT_PUBLIC_DEMO_MODE = originalDemo
})

describe("brand page band", () => {
  it("is byte-identical to the plain band for a brand without art", () => {
    expect(renderToStaticMarkup(<BrandBanner slug="unknown-brand" />)).toBe(PLAIN_BAND)
    expect(renderToStaticMarkup(<BrandBanner slug="constructor" />)).toBe(PLAIN_BAND)
  })

  it("keeps the plain band for an automatic banner still waiting for approval on a live build", () => {
    // Originals is a packs banner: not approved (owner decision 2026-12-12 approved logo and backdrop banners only).
    delete process.env.NEXT_PUBLIC_DEMO_MODE
    expect(renderToStaticMarkup(<BrandBanner slug="originals" />)).toBe(PLAIN_BAND)
    process.env.NEXT_PUBLIC_DEMO_MODE = "1"
    expect(renderToStaticMarkup(<BrandBanner slug="originals" />)).toBe(PLAIN_BAND)
  })

  it("shows an approved logo banner on a live build", () => {
    delete process.env.NEXT_PUBLIC_DEMO_MODE
    const auto = getAutoBrandBanner("cbx", { preview: false })!
    expect(auto).toBeDefined()
    const html = renderToStaticMarkup(<BrandBanner slug="cbx" />)
    expect(html).toContain("<picture>")
    expect(html).toContain(`src="${auto.fallback.src}"`)
  })

  it("fills the same band exactly with an automatic banner on the preview build", () => {
    process.env.NEXT_PUBLIC_DEMO_MODE = "true"
    const auto = getAutoBrandBanner("710-labs")!
    expect(auto).toBeDefined()
    const html = renderToStaticMarkup(<BrandBanner slug="710-labs" />)
    // Same band, same ratio classes: no layout shift. The file has the band's own ratio, so it fills it exactly.
    expect(html).toContain('<div class="bg-band" data-rf-accent="hero" aria-hidden="true"><div data-brand-banner="true" class="relative mx-auto aspect-[8/3] max-w-content overflow-hidden small:aspect-[9/2]"><picture>')
    // One media-scoped AVIF preload per view (React hoists these to the head in a page render).
    expect(html).toContain(`<link rel="preload" as="image" type="image/avif" href="${auto.sources[0].src}" imageSrcSet="${auto.sources[0].src}" media="(max-width:47.99rem)" fetchPriority="high"/>`)
    expect(html).toContain(`<link rel="preload" as="image" type="image/avif" href="${auto.sources[2].src}" imageSrcSet="${auto.sources[2].src}" media="(min-width:48rem)" fetchPriority="high"/>`)
    expect(html).toContain(`media="(max-width:47.99rem)" type="image/avif" srcSet="${auto.sources[0].src}"`)
    expect(html).toContain(`type="image/avif" srcSet="${auto.sources[2].src}"`)
    const img = html.match(/<img\b[^>]*>/)![0]
    expect(img).toContain('alt=""')
    expect(img).toContain(`src="${auto.fallback.src}"`)
    expect(img).toContain('loading="eager"')
    // High priority: it is the largest paint on a phone (approved art keeps "auto").
    expect(img).toContain('fetchPriority="high"')
    expect(img).toContain("absolute inset-0 h-full w-full object-cover")
    expect(img).toContain("[mask-image:linear-gradient(to_right,transparent,black_8%,black_92%,transparent)]")
    expect(html.replace(/<[^>]+>/g, "")).toBe("")
  })

  it("never preloads approved art (it keeps its earlier loading rules)", () => {
    expect(renderToStaticMarkup(<BrandBanner slug="jeeter" />)).not.toContain("<link")
  })

  it("fills the same band with the decorative picture for a brand with art", () => {
    const html = renderToStaticMarkup(<BrandBanner slug="jeeter" />)
    // Same band: same wrapper, same ratio classes (no layout shift).
    expect(html.startsWith('<div class="bg-band" data-rf-accent="hero" aria-hidden="true"><div data-brand-banner="true" class="relative mx-auto aspect-[8/3] max-w-content overflow-hidden small:aspect-[9/2] [container-type:inline-size]"')).toBe(true)
    expect(html).toContain("<picture>")
    expect(html).toContain('media="(max-width:47.99rem)" type="image/avif" srcSet="/banners/jeeter-studio-landscape.avif"')
    expect(html).toContain('type="image/avif" srcSet="/banners/jeeter-studio-desktop.avif"')
    const img = html.match(/<img\b[^>]*>/)![0]
    expect(img).toContain('alt=""')
    expect(img).toContain('src="/banners/jeeter-studio-desktop.webp"')
    expect(img).toContain('width="1440"')
    expect(img).toContain('fetchPriority="auto"')
    expect(img).toContain('height="810"')
    expect(img).toContain('loading="eager"')
    expect(img).toContain('decoding="async"')
    // Fitted, not covering: placed by the per-file band fit (brand-banners.ts), phone values then wide values.
    expect(img).not.toContain("inset-0")
    expect(img).toContain("absolute left-[var(--banner-left)] top-[var(--banner-top)] h-[var(--banner-height)] w-[var(--banner-width)]")
    expect(img).toContain("small:left-[var(--banner-left-wide)] small:top-[var(--banner-top-wide)]")
    expect(img).toContain("--banner-width:min(")
    expect(img).toContain("cqw")
    expect(html).toContain("[container-type:inline-size]")
    // The side edges fade into the band over the same share brand-banners.ts keeps clear of the pack (FADE, 8%).
    expect(img).toContain("[mask-image:linear-gradient(to_right,transparent,black_8%,black_92%,transparent)]")
    // No words on the picture.
    expect(html.replace(/<[^>]+>/g, "")).toBe("")
  })
})
