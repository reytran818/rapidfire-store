import autoManifest from "./data/brandpage-manifest.json"
import autoApprovals from "./data/brandpage-approvals.json"
import { HOME_SLIDES, approvedStudio, publicBannerPath, receiptPacks } from "./home-slides"
import type { BannerSource } from "./home-hero"

/**
 * Brand page band art (owner 2026-12-09): a brand shows the same approved studio art the home slider uses for it, in
 * the existing band. Phones get the 4:3 landscape file (the band is 8:3 there), 48rem and wider the 16:9 desktop file
 * (the band is 9:2). The packs are taller than either band shows under `cover`, so the picture is FITTED instead
 * (owner choice "fit pack, black sides", 2026-12-09): its height is the band height divided by the pack's height share
 * plus 3 percent of the file above and below, it is centred on the pack, and the black band fills the sides. The band's
 * size and ratio never change. Only brands the slider carries are listed; a brand without art keeps today's plain band.
 */
export type BandFit = {
  /**
   * CSS lengths of the absolutely placed picture inside the band. The band is an inline-size container, so `cqw` is a
   * hundredth of the band's width whichever property uses it (a `%` would mean the height in `top` and `height`).
   */
  left: string
  top: string
  width: string
  height: string
  /** The pack box as fractions of the picture (union of the receipt's pack boxes). */
  pack: { left: number; top: number; right: number; bottom: number }
  /** Share of the picture's width faded into the band colour at each side edge. */
  fade: number
}

export type BrandBanner = {
  sources: BannerSource[]
  fallback: { src: string; width: number; height: number }
  fit: { phone: BandFit; desktop: BandFit }
}

const PHONE = "(max-width:47.99rem)"
/** The band's own ratios (brand-banner.tsx): aspect-[8/3] below 48rem, aspect-[9/2] from it. */
const PHONE_BAND = 8 / 3
const WIDE_BAND = 9 / 2
/** Margin kept around the pack, as a share of the file on each side. */
const MARGIN = 0.03
/** Side edge fade, as a share of the picture's width. */
const FADE = 0.08
/**
 * The round logo overlaps the band's lower left: content gutter (1rem on phones, 1.5rem from 640px) plus its 10rem
 * width, plus 0.5rem of air. The pack's left edge is kept right of this.
 */
const LOGO_CLEAR = "12rem"

const n = (x: number) => x.toFixed(6)

/**
 * Fit one file into the band (band width = 100cqw, band height = 100cqw / band ratio):
 * - width W = the smaller of: the width at which the file's height is the band height divided by the pack's height
 *   share plus 3 percent of the file above and below (never wider than the band), and the width at which the pack plus
 *   its margins fits right of the round logo (narrow phones with a wide pack);
 * - the picture is centred on the pack vertically, but never leaves black above or below it;
 * - horizontally it is centred on the pack, moved right so the pack clears the logo, and never so far that the pack
 *   and its margin leave the band on the right. The black band fills whatever the picture leaves at the sides.
 */
function bandFit(record: string | undefined, viewport: string, fileAspect: number, bandAspect: number): BandFit | null {
  const packs = receiptPacks(record, viewport)
  if (!packs) return null
  const pack = {
    left: Math.min(...packs.map((p) => p.left)),
    top: Math.min(...packs.map((p) => p.top)),
    right: Math.max(...packs.map((p) => p.right)),
    bottom: Math.max(...packs.map((p) => p.bottom)),
  }
  // Width (share of the band width) at which the pack and its margins fill the band height exactly.
  const fitted = Math.min(1, fileAspect / (bandAspect * (pack.bottom - pack.top + 2 * MARGIN)))
  const besideLogo = pack.right - pack.left + 2 * MARGIN
  const width = `min(${n(fitted * 100)}cqw, calc((100cqw - ${LOGO_CLEAR}) / ${n(besideLogo)}))`
  const height = `calc(${width} / ${n(fileAspect)})`
  const bandHeight = `calc(100cqw / ${n(bandAspect)})`
  const centre = (pack.top + pack.bottom) / 2
  const top = `max(calc(${bandHeight} - ${height}), min(0px, calc(${bandHeight} / 2 - ${n(centre)} * ${height})))`
  const centred = `calc(50cqw - ${n((pack.left + pack.right) / 2)} * ${width})`
  const clearLogo = `calc(${LOGO_CLEAR} - ${n(pack.left)} * ${width})`
  const rightmost = `calc(100cqw - ${n(pack.right + MARGIN)} * ${width})`
  return { left: `min(max(${centred}, ${clearLogo}), ${rightmost})`, top, width, height, pack, fade: FADE }
}

function brandBanner(slug: string): BrandBanner | null {
  const approved = approvedStudio(slug)
  const images = approved?.studio.images as
    | Record<"desktop" | "landscape", { width: number; height: number; avif: string; webp: string } | undefined>
    | undefined
  const { desktop, landscape } = images ?? {}
  if (!approved || !desktop || !landscape) return null
  const record = approved.studio.record
  const phone = bandFit(record, "landscape", landscape.width / landscape.height, PHONE_BAND)
  const wide = bandFit(record, "desktop", desktop.width / desktop.height, WIDE_BAND)
  // No pack boxes means nothing proves the pack is whole: show the plain band.
  if (!phone || !wide) return null
  return {
    sources: [
      { media: PHONE, type: "image/avif", src: publicBannerPath(landscape.avif), width: landscape.width, height: landscape.height },
      { media: PHONE, type: "image/webp", src: publicBannerPath(landscape.webp), width: landscape.width, height: landscape.height },
      { type: "image/avif", src: publicBannerPath(desktop.avif), width: desktop.width, height: desktop.height },
    ],
    fallback: { src: publicBannerPath(desktop.webp), width: desktop.width, height: desktop.height },
    fit: { phone, desktop: wide },
  }
}

export const BRAND_BANNERS: Readonly<Record<string, BrandBanner>> = Object.fromEntries(
  HOME_SLIDES.flatMap((slide) => {
    const banner = slide.brand ? brandBanner(slide.brand) : null
    return banner ? [[slide.brand!, banner]] : []
  })
)

export function getBrandBanner(slug: string): BrandBanner | undefined {
  return Object.prototype.hasOwnProperty.call(BRAND_BANNERS, slug) ? BRAND_BANNERS[slug] : undefined
}

/**
 * Automatic brand page art (2026-12-11, `brandpage-auto`): every other brand in the brand directory has a banner built
 * by docs/ux-design/banners/tools/brandpage-build.cjs from its own reviewed catalog photos (or its logo, or the house
 * backdrop alone) on one house backdrop. Each file has the band's own ratio (8:3 phone, 9:2 from 48rem), so it fills the
 * band exactly with nothing cut and nothing to fit. Brands with approved studio art (above) keep it.
 *
 * Approval gate (owner question in docs/owner-decisions.md, "Automatic brand page banners"): a banner is SHOWN only when
 * - brandpage/approvals.json approves exactly that art (`approved[brand]` equals the entry's `art_id`, or
 *   `approve_all_art_set` equals the manifest's `art_set`); a rebuild changes the ids, so an approval never carries
 *   over to new art; or
 * - the build is the demo/preview build (`NEXT_PUBLIC_DEMO_MODE === "true"`, the same exact flag the arcade layer and
 *   the demo ordering gate use; inlined at build time, unset on the live store).
 * Otherwise the brand page keeps the plain band. Counsel has not reviewed pack placement.
 */
export type AutoBrandBanner = {
  kind: "packs" | "logo" | "backdrop"
  artId: string
  sources: BannerSource[]
  fallback: { src: string; width: number; height: number }
}

type AutoEntry = {
  brand: string
  variant: string
  kind: string
  art_id?: string
  images?: Record<"desktop" | "phone", { width: number; height: number; avif: string; webp: string }>
}

export type AutoApprovals = { approve_all_art_set: string | null; approved: Record<string, string> }

function autoBanner(entry: AutoEntry): AutoBrandBanner | null {
  const { desktop, phone } = entry.images ?? {}
  if (entry.variant !== "brandpage-auto" || !desktop || !phone || !entry.art_id) return null
  if (entry.kind !== "packs" && entry.kind !== "logo" && entry.kind !== "backdrop") return null
  return {
    kind: entry.kind,
    artId: entry.art_id,
    sources: [
      { media: PHONE, type: "image/avif", src: publicBannerPath(phone.avif), width: phone.width, height: phone.height },
      { media: PHONE, type: "image/webp", src: publicBannerPath(phone.webp), width: phone.width, height: phone.height },
      { type: "image/avif", src: publicBannerPath(desktop.avif), width: desktop.width, height: desktop.height },
    ],
    fallback: { src: publicBannerPath(desktop.webp), width: desktop.width, height: desktop.height },
  }
}

/** Every automatic banner that was built, approved or not. Use `getAutoBrandBanner` to decide what a page shows. */
export const AUTO_BRAND_BANNERS: Readonly<Record<string, AutoBrandBanner>> = Object.fromEntries(
  (autoManifest.brands as AutoEntry[]).flatMap((entry) => {
    const banner = getBrandBanner(entry.brand) ? null : autoBanner(entry)
    return banner ? [[entry.brand, banner]] : []
  })
)

const AUTO_ART_SET: string = (autoManifest as { art_set?: string }).art_set ?? ""

/** True when the owner approved exactly this banner's art (or the whole current set). */
export function isAutoBannerApproved(slug: string, approvals: AutoApprovals = autoApprovals as AutoApprovals): boolean {
  const banner = Object.prototype.hasOwnProperty.call(AUTO_BRAND_BANNERS, slug) ? AUTO_BRAND_BANNERS[slug] : undefined
  if (!banner) return false
  if (approvals.approve_all_art_set && approvals.approve_all_art_set === AUTO_ART_SET) return true
  return Object.prototype.hasOwnProperty.call(approvals.approved, slug) && approvals.approved[slug] === banner.artId
}

/** The demo/preview build (the existing exact flag); never set on the live store. */
export function isPreviewBuild(): boolean {
  return process.env.NEXT_PUBLIC_DEMO_MODE === "true"
}

/** The automatic banner a brand page shows: approved art anywhere, pending art only on the preview build. */
export function getAutoBrandBanner(
  slug: string,
  { preview = isPreviewBuild(), approvals = autoApprovals as AutoApprovals }: { preview?: boolean; approvals?: AutoApprovals } = {}
): AutoBrandBanner | undefined {
  if (!Object.prototype.hasOwnProperty.call(AUTO_BRAND_BANNERS, slug)) return undefined
  return preview || isAutoBannerApproved(slug, approvals) ? AUTO_BRAND_BANNERS[slug] : undefined
}
