/**
 * Home page hero (original layout, DECISIONS.md "Original layout"). The picture and the words are content, kept here
 * so the owner can review and swap them in one place.
 *
 * PICTURE: the original desktop and phone artwork, restored with the owner's approval on 2026-11-13.
 * Optimised AVIF and WebP copies live in public/brand. HeroPicture shares the exact responsive image request with the gate.
 *
 * WORDS: style B (owner, 2026-12-27). Search titles and descriptions stay separate.
 */
export const HOME_HERO = {
  src: "/brand/home-hero-desktop.webp",
  mobileSrc: "/brand/home-hero-mobile.webp",
  avifSrc: "/brand/home-hero-desktop.avif",
  mobileAvifSrc: "/brand/home-hero-mobile-618.avif",
  /** Decorative: the words below carry the meaning. */
  alt: "",
  cta: { label: "See the menu", href: "/store" },
} as const

/**
 * HOME BANNER: the approved multi-brand banner home-multi (owner answer to question 53, 2026-12-02; counsel approval
 * reported by the CEO). The sources are copied exactly from docs/ux-design/banners/README.md "Phone home hero": four
 * portrait phone frames, tallest first because the browser takes the first match, then the desktop file. Each source
 * carries its own width and height so the picture reserves its box (no layout shift). The age gate keeps HOME_HERO.
 */
const TALL =
  "(max-width:47.99rem) and (max-width:356.99px) and (max-aspect-ratio:1000/2098), (max-width:47.99rem) and (min-width:357px) and (max-width:403.99px) and (max-aspect-ratio:1000/2062), (max-width:47.99rem) and (min-width:404px) and (max-aspect-ratio:1000/2035)"
const UPPER =
  "(max-width:47.99rem) and (max-width:357.99px) and (max-aspect-ratio:1000/1977), (max-width:47.99rem) and (min-width:358px) and (max-width:405.99px) and (max-aspect-ratio:1000/1939), (max-width:47.99rem) and (min-width:406px) and (max-aspect-ratio:1000/1913)"
const MID =
  "(max-width:47.99rem) and (max-width:357.99px) and (max-aspect-ratio:1000/1868), (max-width:47.99rem) and (min-width:358px) and (max-width:405.99px) and (max-aspect-ratio:1000/1830), (max-width:47.99rem) and (min-width:406px) and (max-aspect-ratio:1000/1803)"
const PHONE = "(max-width:47.99rem)"

export type BannerSource = { media?: string; type: "image/avif" | "image/webp"; src: string; width: number; height: number }

const pair = (media: string | undefined, name: string, width: number, height: number): BannerSource[] => [
  { media, type: "image/avif", src: `/banners/${name}.avif`, width, height },
  { media, type: "image/webp", src: `/banners/${name}.webp`, width, height },
]

export const HOME_BANNER = {
  sources: [
    ...pair(TALL, "home-multi-mobile-tall", 828, 1530),
    ...pair(UPPER, "home-multi-mobile-upper", 828, 1423),
    ...pair(MID, "home-multi-mobile-mid", 828, 1327),
    ...pair(PHONE, "home-multi-mobile", 828, 1240),
    // The desktop AVIF; the img below is its WebP fallback.
    pair(undefined, "home-multi-desktop", 1600, 900)[0],
  ],
  fallback: { src: "/banners/home-multi-desktop.webp", width: 1600, height: 900 },
  /** Factual alternative text from docs/ux-design/banners/banners.json. */
  alt: "Connected and Originals jars, a 710 Labs hashish box and loose Deep East flower on wet slate beneath redwoods.",
} as const

export const HOME_HEADLINE = "Go ahead. Be picky."
export const HOME_SUBLINE =
  "Find your brand. Compare sizes. Cannabis delivery for adults 21 and over."
