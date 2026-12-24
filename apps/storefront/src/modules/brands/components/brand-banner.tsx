import type { CSSProperties } from "react"
import { getAutoBrandBanner, getBrandBanner } from "@lib/content/brand-banners"

const BAND = "relative mx-auto aspect-[8/3] max-w-content overflow-hidden small:aspect-[9/2]"

/**
 * The brand page cover band. A brand with approved slider art (brand-banners.ts) shows it inside the band; any other
 * brand gets exactly the plain band it always had. The band keeps its own ratio, so the picture never moves the page.
 * The picture is fitted so the whole pack shows (brand-banners.ts `bandFit`): it is placed absolutely by per-file
 * lengths, the black band fills the sides, and its side edges fade into the band so the seam reads as deliberate.
 *
 * Loading: the band sits in the static shell above the streamed product grid, so the picture is discovered and fetched
 * before any grid photo exists. `loading="eager"` because it is always in the first view (lazy would only wait for
 * layout); `fetchPriority="auto"` (not high) so it never outranks the fonts and logo the shell already asks for, and
 * not low because on most viewports it is the largest image and holding it back would delay the paint it decides.
 * Nothing is preloaded. The files are the slider's exact approved copies, served without the optimiser.
 *
 * Every other brand gets its automatic banner (brand-banners.ts `AUTO_BRAND_BANNERS`): files with the band's own ratio
 * that fill it exactly (`inset-0`, nothing cut), with the same side fade and eager loading. It asks for
 * `fetchPriority="high"` and a media-scoped AVIF preload: on a 375 px phone under a slow 4G profile it is the page's
 * largest paint, and without them it arrived 230 to 400 ms after the heading that is the paint without it (lane
 * brand-banners-all measurement). A brand without either still renders the plain band.
 */
export default function BrandBanner({ slug }: { slug: string }) {
  const fitted = getBrandBanner(slug)
  const auto = fitted ? undefined : getAutoBrandBanner(slug)
  const banner = fitted ?? auto
  if (!banner) {
    return (
      <div className="bg-band" data-rf-accent="hero" aria-hidden>
        <div data-brand-banner className={BAND} />
      </div>
    )
  }
  // Approved art is fitted by per-file lengths in an inline-size container (cqw); an automatic banner has the band's own
  // ratio and simply fills it. One picture element serves both, so the side fade is written once.
  const placement = fitted
    ? "left-[var(--banner-left)] top-[var(--banner-top)] h-[var(--banner-height)] w-[var(--banner-width)] max-w-none small:left-[var(--banner-left-wide)] small:top-[var(--banner-top-wide)] small:h-[var(--banner-height-wide)] small:w-[var(--banner-width-wide)]"
    : "inset-0 h-full w-full"
  const style = fitted
    ? ({
        "--banner-left": fitted.fit.phone.left,
        "--banner-top": fitted.fit.phone.top,
        "--banner-width": fitted.fit.phone.width,
        "--banner-height": fitted.fit.phone.height,
        "--banner-left-wide": fitted.fit.desktop.left,
        "--banner-top-wide": fitted.fit.desktop.top,
        "--banner-width-wide": fitted.fit.desktop.width,
        "--banner-height-wide": fitted.fit.desktop.height,
      } as CSSProperties)
    : undefined
  return (
    <div className="bg-band" data-rf-accent="hero" aria-hidden>
      <div data-brand-banner className={fitted ? `${BAND} [container-type:inline-size]` : BAND}>
        {/* Automatic banners only: one media-scoped AVIF preload per view, hoisted to the head (href plus imageSrcSet,
            or React leaves the link in the body), so the phone file starts before the streamed body reaches the band. */}
        {auto
          ? [auto.sources[0], auto.sources[2]].map((source, i) => (
              <link
                key={source.src}
                rel="preload"
                as="image"
                type="image/avif"
                href={source.src}
                imageSrcSet={source.src}
                media={i === 0 ? source.media : "(min-width:48rem)"}
                fetchPriority="high"
              />
            ))
          : null}
        <picture>
          {banner.sources.map((source) => (
            <source
              key={`${source.media ?? "all"}-${source.type}`}
              media={source.media}
              type={source.type}
              srcSet={source.src}
              width={source.width}
              height={source.height}
            />
          ))}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={banner.fallback.src}
            width={banner.fallback.width}
            height={banner.fallback.height}
            alt=""
            loading="eager"
            fetchPriority={fitted ? "auto" : "high"}
            decoding="async"
            style={style}
            className={`absolute ${placement} object-cover [mask-image:linear-gradient(to_right,transparent,black_8%,black_92%,transparent)]`}
          />
        </picture>
      </div>
    </div>
  )
}
