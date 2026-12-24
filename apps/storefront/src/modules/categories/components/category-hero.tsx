import type { ReactNode } from "react"
import Sticker from "@modules/common/icons/sticker"
import ActionButton from "@modules/design/components/action-button"
import { getImageProps } from "next/image"
import { getBackendUrl } from "@lib/util/backend-url"
import { DEFAULT_HERO_IMAGE_SIZE, type HeroImageSize } from "@lib/util/hero-image-size"
import HidePhotoOnError from "./hide-photo-on-error"

type CategoryHeroProps = {
  title: string
  /** The category's own tagline ("Wide Lush Strains"). */
  tagline: string | null
  /** In-stock products in the category. */
  itemCount: number
  /** category.metadata.hero_image, the picture the category data already carries. */
  image: string | null
  /** "Find Deals" shows only while a deal is live. */
  hasDeals: boolean
  dealsAction?: ReactNode
  /** The picture's real size (`hero_image_dimensions`); the current square set when unknown. */
  imageSize?: HeroImageSize | null
}

const LOOPBACK = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\]|0\.0\.0\.0)$/i

function backendHost(): string | null {
  try {
    return new URL(getBackendUrl()).host
  } catch {
    return null
  }
}

/**
 * Whether the catalog's hero URL can ever be served to a shopper. Uploads live on the backend (`/static/...`), never on
 * the storefront origin, so a bare `/static/` path 400s in the optimiser (QA 2026-12-08: every category on the hosted
 * preview). A loopback host other than the configured backend is a development machine's address (the imported data
 * names `localhost:9100`). Neither is drawn: the band falls back to its plain black layout instead of an empty picture.
 */
export function servableHeroImage(image: string): boolean {
  if (image.startsWith("//")) return false
  if (image.startsWith("/")) return !/^\/static(\/|$)/i.test(image)
  if (!/^https?:\/\//i.test(image)) return false
  try {
    const url = new URL(image)
    return !LOOPBACK.test(url.hostname) || url.host === backendHost()
  } catch {
    return false
  }
}

/** Band heights reserved by `.rf-cat-hero` (catalog.css; a test keeps the two in step). */
export const PHONE_BAND_MIN_REM = 10
export const PHONE_BAND_MAX_REM = 24
/**
 * Room a phone keeps for the header, the controls under the band and the first product row (`--cat-hero-phone-room`
 * in catalog.css, the one variable of DECISIONS.md "phone category band height"): the band is
 * clamp(PHONE_BAND_MIN_REM, 100svh - this, PHONE_BAND_MAX_REM).
 */
export const PHONE_BAND_ROOM_REM = 30
export const DESKTOP_BAND_REM = 22
/**
 * A picture narrower than this (width / height) leaves most of a desktop band empty beside it, so the band is
 * extended with a blurred, darkened continuation of the same picture (owner 2026-12-11: "shouldn't it be full width").
 * A wider picture already carries the band and keeps the single-img path unchanged.
 */
export const FILL_MAX_RATIO = 2

const rem = (value: number) => `${Math.ceil(value * 100) / 100}rem`

/**
 * One shape rule for every picture, at every width: the box is the band's height at the picture's OWN aspect ratio,
 * on the content's right edge, never wider than the band, and the picture covers that box (a square is shown whole, a
 * wide picture wide; a wide picture on a phone is trimmed at its sides only). The picture is therefore drawn band
 * height x ratio wide. The sizes promise exactly that: from 768px DESKTOP_BAND_REM x ratio (never wider than the
 * viewport); on phones the band's own clamp (vh stands in for svh, which sizes cannot read; vh is never smaller, so the
 * candidate is never too soft), so a 360 x 640 phone at 3x picks a 640px file, not the 1200px one (review round 3,
 * finding 6). A browser that cannot read min()/max() in sizes falls back to 100vw, the old over-fetch, never worse.
 */
export function heroPhotoSizes({ width, height }: HeroImageSize): string {
  const ratio = width / height
  const band = `max(${PHONE_BAND_MIN_REM}rem, min(${PHONE_BAND_MAX_REM}rem, 100vh - ${PHONE_BAND_ROOM_REM}rem))`
  const phone = ratio === 1 ? band : `calc(${Math.round(ratio * 1000) / 1000} * ${band})`
  return `(min-width: 768px) min(100vw, ${rem(DESKTOP_BAND_REM * ratio)}), ${phone}`
}

/** Responsive candidates from the existing optimiser, at the picture's real size. */
function photoProps(image: string, size: HeroImageSize) {
  if (!servableHeroImage(image)) return
  try {
    const sizes = heroPhotoSizes(size)
    const { props } = getImageProps({ src: image, alt: "", width: size.width, height: size.height, sizes })
    return { src: props.src, srcSet: props.srcSet, sizes: props.sizes, width: size.width, height: size.height }
  } catch {
    // An unusable catalog URL leaves the plain band.
    return
  }
}

export default function CategoryHero({ title, tagline, itemCount, image, hasDeals, dealsAction, imageSize }: CategoryHeroProps) {
  const size = imageSize ?? DEFAULT_HERO_IMAGE_SIZE
  const photo = image ? photoProps(image, size) : undefined
  const fill = size.width / size.height < FILL_MAX_RATIO
  return (
    // The band's height is reserved by CSS (`.rf-cat-hero`, catalog.css) and never depends on the picture, so the
    // plain band, the picture band and a picture that fails late all have the same height (CLS 0).
    <section data-hero data-rf-accent="section" aria-labelledby="category-title" data-photo={photo ? "" : undefined}
      className="rf-cat-hero bg-band text-white">
      {photo && (
        <div aria-hidden className="rf-cat-hero-media [&[data-photo-failed]]:invisible" data-hero-frame data-testid="category-hero-image">
          {/* The one picture: eager and high priority, in the server HTML for the preload scanner; React hoists a
              preload of the same candidates into the head, built from this first (and only) img of the address, so the
              hint carries the high priority too. `aspect-ratio` is the picture's own shape: CSS sizes the box from it
              from 768px (a square shown whole, a wide picture wide); phones cover the band. */}
          {/* eslint-disable-next-line @next/next/no-img-element -- getImageProps output: the optimiser's own candidates */}
          <img {...photo} alt="" className="rf-cat-hero-photo" loading="eager" decoding="async" fetchPriority="high"
            style={{ aspectRatio: `${size.width} / ${size.height}` }} />
          {/* The fill (a square or near-square picture only): the SAME candidates, so the browser draws it from the
              download the sharp picture already made; lazy, so React never preloads it and it never competes with the
              sharp picture. It is never shown below 768px (display:none: never a phone's LCP element or layer). From
              768px CSS lays it out at four times the band and scales it to a quarter, so its LCP size is a fraction
              of its layout box while it is rasterised, blurred and darkened at about the band's own size.
              `--cat-hero-fill` in catalog.css switches it off (plain black band). */}
          {fill && (
            // eslint-disable-next-line @next/next/no-img-element -- the same getImageProps candidates as the picture
            <img src={photo.src} srcSet={photo.srcSet} sizes={photo.sizes} alt="" className="rf-cat-hero-fill"
              loading="lazy" decoding="async" />
          )}
          <HidePhotoOnError />
        </div>
      )}
      <div className="rf-cat-hero-copy content-container">
        {/* The scrim belongs to the text (`.rf-cat-hero-text::before`), not to the band: it starts a fixed distance
            above the first line, so enlarged text can never grow out of it. */}
        <div className="rf-cat-hero-text">
          <div className="grid min-w-0 gap-2 small:gap-3">
            <p className="flex items-center gap-2 font-ui text-micro font-medium uppercase" data-testid="category-count">
              <Sticker shape="bolt" size={18} />
              <span>{itemCount} {itemCount === 1 ? "item" : "items"}</span>
            </p>
            <h1 id="category-title" className="break-words font-display text-display font-semibold tracking-tight">{title}</h1>
            {tagline && <p className="break-words text-prose">{tagline}</p>}
          </div>
          <div className="flex flex-wrap gap-3">
            <ActionButton href="/brands" variant="outline" className="!whitespace-normal text-center">
              Shop by Brand
            </ActionButton>
            {dealsAction ?? (hasDeals && (
              <ActionButton href="/deals" variant="outline" className="!whitespace-normal text-center">
                Find Deals
              </ActionButton>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}
