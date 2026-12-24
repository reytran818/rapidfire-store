import manifest from "./data/banners.json"
import homeRecipe from "./data/home-multi.json"
import houseRecord from "./data/home-house-studio.json"
import devourRecord from "./data/devour-studio.json"
import stiiizyRecord from "./data/stiiizy-studio.json"
import jeeterRecord from "./data/jeeter-studio.json"
import dealsAmberRecord from "./data/deals-studio-amber.json"
import { getBrandLogo } from "@lib/brand-logos"
import { HOME_BANNER, HOME_HEADLINE, HOME_SUBLINE, type BannerSource } from "./home-hero"
import { desktopPlan, desktopStyle, logoDisplay, type Box, type DesktopSide } from "./home-slide-desktop"

type Banner = { sources: readonly BannerSource[]; fallback: { src: string; width: number; height: number }; alt: string; copyZones: Record<number, number> }
type Desktop = { side: DesktopSide; style: Record<string, string> }
type Logo = { src: string; width: number; height: number; displayHeight: number }
export type HomeSlide = { id: string; title: string; href: string; subline?: string; brand?: string; banner: Banner; desktop: Desktop; logo?: Logo }

// Pack boxes of each delivered desktop file (re-plate receipts, keyed by the manifest's own `record` path).
type Receipt = { files: { viewport: string; format: string; width: number; height: number; packs: { box: { left: number; top: number; width: number; height: number } }[] }[] }
const RECEIPTS: Record<string, Receipt> = {
  "shots/home-house-studio-replate.json": houseRecord, "shots/devour-studio-replate.json": devourRecord,
  "shots/stiiizy-studio-replate.json": stiiizyRecord, "shots/jeeter-studio-replate.json": jeeterRecord,
  "shots/deals-studio-amber-replate.json": dealsAmberRecord,
}
/** Pack boxes (fractions of the file) of one delivered studio file; shared with the brand page band (brand-banners.ts). */
export function receiptPacks(record: string | undefined, viewport = "desktop"): Box[] | null {
  const file = record ? RECEIPTS[record]?.files.find((f) => f.viewport === viewport && f.format === "webp") : undefined
  if (!file?.packs.length) return null
  return file.packs.map(({ box }) => ({ left: box.left / file.width, top: box.top / file.height, right: (box.left + box.width) / file.width, bottom: (box.top + box.height) / file.height }))
}
// Home-multi has no compositor receipt: its recipe's conservative x / base / height / maxWidth boxes.
const multiPacks: Box[] = homeRecipe.packs.map((p) => ({ left: p.x - p.maxWidth / 2, right: p.x + p.maxWidth / 2, top: p.base - p.height, bottom: p.base }))

// Owner decisions 61, 63 and 68. One line adds/removes a slide; the manifest owns images and approval.
// `side`: where the desktop copy sits on the picture's empty area (home-slide-desktop.ts derives the zone).
const SLIDES = [
  { id: "home-multi", title: HOME_HEADLINE, href: "/store", subline: HOME_SUBLINE, side: "end" },
  { id: "home-house", title: "Rapid Fire", href: "/store", side: "top" },
  { id: "deals", title: "Deals", href: "/deals", side: "end" },
  { id: "devour", title: "Devour", href: "/brands/devour", brand: "devour", side: "start" },
  { id: "stiiizy", title: "Stiiizy", href: "/brands/stiiizy", brand: "stiiizy", side: "start" },
  { id: "jeeter", title: "Jeeter", href: "/brands/jeeter", brand: "jeeter", side: "start" },
] as const

/** A brand logo replaces the name only when the store has one sharp enough for its shown size (owner 2026-12-04). */
function brandLogo(brand: string | undefined): Logo | undefined {
  const file = brand ? getBrandLogo(brand) : undefined
  const shown = file && logoDisplay(file)
  return file && shown ? { ...file, displayHeight: shown.height } : undefined
}

function approvedPacks(id: string): Box[] | null {
  if (id === "home-multi") return multiPacks
  const entry = manifest.find((banner) => banner.id === id)
  const studio = id === "deals" ? entry?.studio?.alternate : entry?.studio
  return receiptPacks(studio?.record)
}

/**
 * The approved studio art the slider shows for one manifest entry, or null. The brand page band (brand-banners.ts)
 * uses the same selection, so a brand page never shows art the slider would withhold.
 */
export function approvedStudio(id: string) {
  const entry = manifest.find((banner) => banner.id === id)
  if (!entry?.slider || entry.approval !== "approved-owner-counsel-reported" ||
    (entry.group === "brands" ? entry.slider.approval !== "approved by owner"
      : !["owner-directed", "approved by owner"].includes(entry.slider.approval))) return null
  // Decision 68 selects the amber alternative for Deals. Page mastheads keep their
  // separate parent art; portrait dimensions and copy boundaries stay slider-owned.
  const studio = id === "deals" ? entry.studio?.alternate : entry.studio
  if (!studio || studio.approval !== "approved" || studio.fidelity !== "passed") return null
  return { entry: entry as typeof entry & { slider: NonNullable<typeof entry.slider> }, studio }
}

/** Public copy of a delivered file: `assets/studio/x.webp` is served as `/banners/x.webp`. */
export const publicBannerPath = (file: string) => `/banners/${file.split("/").pop()}`

function approvedBanner(id: string): Banner | null {
  if (id === "home-multi") return {
    ...HOME_BANNER,
    copyZones: Object.fromEntries([homeRecipe.portrait, homeRecipe.portraitMid, homeRecipe.portraitUpper, homeRecipe.portraitTall].map((frame) => [frame.height, frame.textFrom])),
  }
  const approved = approvedStudio(id)
  if (!approved) return null
  const { entry, studio } = approved
  const images = {
    mobile: { ...studio.images.mobile, textFrom: entry.slider.images.mobile.textFrom },
    mobileMid: { ...studio.images.mobileMid, textFrom: entry.slider.images.mobileMid.textFrom },
    mobileUpper: { ...studio.images.mobileUpper, textFrom: entry.slider.images.mobileUpper.textFrom },
    mobileTall: { ...studio.images.mobileTall, textFrom: entry.slider.images.mobileTall.textFrom },
  }
  const phone = [images.mobileTall, images.mobileUpper, images.mobileMid, images.mobile]
  const publicPath = publicBannerPath
  return {
    copyZones: Object.fromEntries(phone.map((frame) => [frame.height, frame.textFrom])),
    sources: [
      ...phone.flatMap((frame, index): BannerSource[] => [
        { media: HOME_BANNER.sources[index * 2].media, type: "image/avif", src: publicPath(frame.avif), width: frame.width, height: frame.height },
        { media: HOME_BANNER.sources[index * 2].media, type: "image/webp", src: publicPath(frame.webp), width: frame.width, height: frame.height },
      ]),
      { type: "image/avif", src: publicPath(studio.images.desktop.avif), width: studio.images.desktop.width, height: studio.images.desktop.height },
    ],
    fallback: { src: publicPath(studio.images.desktop.webp), width: studio.images.desktop.width, height: studio.images.desktop.height },
    alt: studio.alt,
  }
}

export const HOME_SLIDES: HomeSlide[] = SLIDES.flatMap(({ side, ...slide }) => {
  const banner = approvedBanner(slide.id)
  const packs = approvedPacks(slide.id)
  // No pack boxes means no proof the desktop copy clears the products: the slide is withheld, never guessed.
  if (!banner || !packs) return []
  const plan = desktopPlan(packs, side)
  const logo = brandLogo("brand" in slide ? slide.brand : undefined)
  return [{ ...slide, banner, desktop: { side, style: desktopStyle(plan) }, ...(logo ? { logo } : {}) }]
})

/** Public catalog only. This lane has no orders; available counts are the approved ranking fallback. */
export function selectHomeSlides(brands: readonly { slug: string; available: number; count?: number }[], liveDeal: boolean): HomeSlide[] {
  const available = new Map(brands.map((brand) => [brand.slug, brand.available]))
  const site = HOME_SLIDES.filter((slide) => !slide.brand && (slide.id !== "deals" || liveDeal))
  const ranked = HOME_SLIDES.filter((slide) => slide.brand && (available.get(slide.brand) ?? 0) > 0)
    .sort((a, b) => available.get(b.brand!)! - available.get(a.brand!)!)
  return [...site, ...ranked.slice(0, 3)]
}
