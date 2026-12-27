import { HOME_HERO } from "@lib/content/home-hero"
import ActionButton from "@modules/design/components/action-button"
import { ArrowRightIcon } from "@modules/design/components/icons"
import HeroHeaderState from "@modules/layout/components/hero-header-state"
import { HOME_SLIDES, type HomeSlide } from "@lib/content/home-slides"
import HeroSliderControls from "./hero-slider-controls"
import Sticker, { STICKER_BOLT_PATH, STICKER_FILL, STICKER_INK } from "@modules/common/icons/sticker"
import { browsingLevel } from "@modules/common/components/arcade/boundary"
import { heroVolt, type VoltIntensity } from "@lib/content/hero-volt"
import type { CSSProperties } from "react"

// The leading half of the shared bolt, including its relative horizontal notch.
// Derive it from the shared path so the cut cannot drift into a second bolt design.
const bolt = STICKER_BOLT_PATH.match(/-?\d+(?:\.\d+)?/g)!.map(Number)
const edge = [[bolt[0], bolt[1]], [bolt[2], bolt[3]], [bolt[2] + bolt[4], bolt[3]], [bolt[5], bolt[6]]]
const polygon = (offset: number, reverse = false) => `polygon(${edge.map(([x, y]) => `${offset + (reverse ? -1 : 1) * x / 24 * 20}% ${(y - 2) * 5}%`).join(",")}, ${reverse ? "0% 100%,0% 0%" : "100% 100%,100% 0%"})`
const cutStyle = {
  "--rf-cut-from": polygon(100), "--rf-cut-to": polygon(-20),
  "--rf-cut-land": polygon(-8), "--rf-cut-back-land": polygon(108, true),
  "--rf-cut-back-from": polygon(0, true), "--rf-cut-back-to": polygon(120, true),
} as CSSProperties

/**
 * Home hero with the approved multi-brand banner (docs/ux-design/banners/README.md "Phone home hero").
 *
 * Phones (below 48rem): the hero fills the first screen between the top bar and the tab bar on a black ground; the
 * whole portrait picture shows (contain, from the top) and the headline, line and action sit ON the picture at its
 * bottom, over the fade baked into the file. The frame shrink-wraps the displayed picture, so the copy is pinned to the
 * picture's bottom, never to the hero's. Tablets (48rem to 63.99rem) keep main's arrangement: the copy first, then a
 * reserved 18rem picture frame the desktop file covers. Desktop (64rem and wider) runs the picture edge to edge and sets
 * the copy on the picture's own empty area, in a pack-free zone per slide (home-slide-desktop.ts, shell.css).
 * The picture is first in the frame so the eager, high-priority image leads the markup (LCP).
 * The other approved pictures carry only data sources until navigation intent. Every slide uses the shared magenta primary action.
 */
export default function HomeHero({ slides = [HOME_SLIDES[0]], volt = heroVolt(browsingLevel()) }: { slides?: HomeSlide[]; volt?: VoltIntensity | null }) {
  // Slider electricity (owner 2026-12-05): only a real carousel on the level 2 layer; a live build renders none of it.
  const charged = slides.length > 1 ? volt : null
  return (
    <section
      data-hero
      data-home-hero
      data-rf-accent="hero"
      aria-labelledby="home-title"
      aria-roledescription={slides.length > 1 ? "carousel" : undefined}
      tabIndex={slides.length > 1 ? 0 : undefined}
      data-volt={charged ?? undefined}
      style={charged ? { ...cutStyle, "--volt-fill": STICKER_FILL, "--volt-ink": STICKER_INK } as CSSProperties : cutStyle}
      className="rf-editorial-home rf-home-banner rf-home-slider relative bg-band text-white"
    >
      <div data-hero-track className="rf-hero-track">
      {slides.map((slide, index) => {
        const first = index === 0
        const Heading = first ? "h1" : "h2"
        return <div key={slide.id} data-hero-slide={slide.id} data-hero-side={slide.desktop.side} style={slide.desktop.style as CSSProperties} data-copy-zones={JSON.stringify(slide.banner.copyZones)} role="group" aria-roledescription="slide" aria-label={`${index + 1} of ${slides.length}`} inert={!first}>
      <div className="rf-home-banner-frame relative small:grid small:grid-cols-1">
        <div className="rf-home-banner-art relative overflow-hidden small:order-2 small:min-h-72">
          <picture>
            {slide.banner.sources.map((source) => (
              <source
                key={`${source.media ?? "all"}-${source.type}`}
                media={source.media}
                type={source.type}
                srcSet={first ? source.src : undefined}
                data-srcset={first ? undefined : source.src}
                width={source.width}
                height={source.height}
              />
            ))}
            {/* Exact approved files, no optimiser rewrite: the media queries were derived for these frames. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={first ? slide.banner.fallback.src : undefined}
              data-src={first ? undefined : slide.banner.fallback.src}
              width={slide.banner.fallback.width}
              height={slide.banner.fallback.height}
              alt={slide.banner.alt}
              loading={first ? "eager" : "lazy"}
              fetchPriority={first ? "high" : "auto"}
              decoding="async"
              className="rf-home-banner-img"
            />
          </picture>
        </div>
        <div className="rf-home-banner-copy rf-editorial-home-copy grid min-w-0 grid-cols-1 content-center gap-3 px-4 pb-6 sm:px-6 small:order-1 small:gap-4 small:py-6">
          <Heading id={first ? "home-title" : undefined} className="max-w-[14ch] break-words text-balance font-display text-4xl font-bold tracking-tight small:text-5xl">
            {slide.logo ? (
              // The brand logo replaces the name; the name stays the heading's text through the alt (owner 2026-12-04).
              // eslint-disable-next-line @next/next/no-img-element
              <img
                className="rf-hero-logo"
                src={first ? slide.logo.src : undefined}
                data-src={first ? undefined : slide.logo.src}
                width={slide.logo.width}
                height={slide.logo.height}
                alt={slide.title}
                loading={first ? "eager" : "lazy"}
                decoding="async"
                style={{ "--hero-logo-h": `${slide.logo.displayHeight}px` } as CSSProperties}
              />
            ) : slide.title}
          </Heading>
          {slide.subline && <p className="max-w-prose text-prose">{slide.subline}</p>}
          <ActionButton
            href={slide.href}
            variant="primary"
            data-testid="hero-shop-now"
            className={`!min-h-12 !whitespace-normal transition-transform active:scale-[.98] active:duration-instant motion-reduce:transform-none motion-reduce:transition-none desktop:justify-self-start`}
            trailing={<>
              <ArrowRightIcon size={18} aria-hidden />
              {charged && <span className="rf-volt-spark" aria-hidden="true">
                <Sticker shape="bolt" size={20} />
                <svg className="rf-volt-rays" viewBox="0 0 12 16" focusable="false"><path d="M1 3 5 1.5M2 8h5M1 13l4 1.5" /></svg>
              </span>}
            </>}
          >
            {slide.brand ? "Shop this brand" : slide.href === "/deals" ? "View deals" : HOME_HERO.cta.label}
          </ActionButton>
        </div>
      </div>
        </div>
      })}
      </div>
      {slides.length > 1 && <>
        <div className="rf-hero-controls">
        <div className="rf-hero-dots" aria-label="Choose a slide">
          {slides.map((slide, index) => <button key={slide.id} type="button" data-hero-dot={index} aria-label={`Show ${slide.title}`} aria-current={index === 0 ? "true" : "false"} disabled className="min-h-11 min-w-11">
            <svg width="6" height="6" viewBox="0 0 6 6" aria-hidden><circle cx="3" cy="3" r="2" /></svg>
          </button>)}
        </div>
        <button type="button" data-hero-step="-1" aria-label="Previous slide" disabled className="rf-hero-arrow min-h-11 min-w-11"><ArrowRightIcon size={18} aria-hidden className="rotate-180" /></button>
        <button type="button" data-hero-step="1" aria-label="Next slide" disabled className="rf-hero-arrow min-h-11 min-w-11"><ArrowRightIcon size={18} aria-hidden /></button>
        {charged && <span className="rf-hero-volt" data-volt-layer="" aria-hidden="true">
          <svg className="rf-volt-arc" height="44" focusable="false"><path className="rf-volt-glow" pathLength={1} /><path className="rf-volt-core" pathLength={1} /><path className="rf-volt-fork" pathLength={1} /></svg>
          <span className="rf-volt-dot">
            <svg className="rf-volt-halo" viewBox="0 0 32 38" focusable="false"><path d="M4 26l3-1.5 1 3 3-2M19 33l2 2.5 2-2 2 2.5M6 9l2.5 1.5.5-3 3 2" /></svg>
            <Sticker shape="bolt" size={16} />
          </span>
        </span>}
        </div>
        <span className="sr-only" data-hero-status aria-live="polite" aria-atomic="true" />
        {/* The slide-change cut edge is live electricity (owner 2026-12-05), drawn fresh on every change by hero-volt.ts;
            the server renders empty paths, so nothing shows before a change and there is no hydration difference. */}
        {charged && <div className="rf-hero-edge" aria-hidden data-volt-edge={edge.map((p) => p.join(",")).join(" ")}>
          <div className="rf-hero-rim"><svg className="rf-cut-arc" preserveAspectRatio="none" focusable="false">
            {[0, 1, 2].map((i) => <g key={i} className="rf-cut-frame"><path className="rf-cut-glow" /><path className="rf-cut-core" /></g>)}
            {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => <path key={i} className="rf-cut-spark" />)}
          </svg></div>
        </div>}
        <HeroSliderControls key={slides.map((slide) => slide.id).join(",")} />
      </>}
      {/* After the picture: the header observer is not in front of the LCP image in document order. */}
      <HeroHeaderState />
    </section>
  )
}
