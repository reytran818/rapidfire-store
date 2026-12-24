// Temporary static source. Admin-managed brand assets can replace this lookup later.
export type BrandLogo = { src: string; width: number; height: number }

// Replacing artwork needs a new source URL (bump the ?v= suffix): optimized images, and since the brand page mark
// loads the files directly, /brand-logos/* itself, are cached for a year as immutable (the header rule in next.config.js).
// Every entry therefore carries a version suffix.
// The -full-colour version suffix also identifies these marks to card CSS after URL encoding.
export const brandLogos: Readonly<Record<string, BrandLogo>> = {
  "710-labs": { src: "/brand-logos/710-labs.webp?v=1", width: 600, height: 126 },
  "alien-labs": { src: "/brand-logos/alien-labs.webp?v=1", width: 398, height: 217 },
  "big-chief": { src: "/brand-logos/big-chief.webp?v=1", width: 600, height: 237 },
  "blem": { src: "/brand-logos/blem.webp?v=2", width: 1390, height: 470 },
  "blinkers": { src: "/brand-logos/blinkers.webp?v=1", width: 600, height: 131 },
  "booney-acres": { src: "/brand-logos/booney-acres.webp?v=1", width: 600, height: 111 },
  "bosky": { src: "/brand-logos/bosky.webp?v=1", width: 600, height: 136 },
  "boutiq": { src: "/brand-logos/boutiq.webp?v=1", width: 600, height: 197 },
  "buddah-bear": { src: "/brand-logos/buddah-bear.webp?v=1-full-colour", width: 480, height: 406 },
  "cali-kush-farms": { src: "/brand-logos/cali-kush-farms.webp?v=1", width: 493, height: 300 },
  "california-honey": { src: "/brand-logos/california-honey.webp?v=1", width: 218, height: 300 },
  "cam": { src: "/brand-logos/cam.webp?v=1", width: 600, height: 186 },
  "camino": { src: "/brand-logos/camino.webp?v=2", width: 1424, height: 336 },
  "caviar-gold": { src: "/brand-logos/caviar-gold.webp?v=1", width: 600, height: 265 },
  "cbx": { src: "/brand-logos/cbx.webp?v=1", width: 570, height: 300 },
  "coldfire": { src: "/brand-logos/coldfire.webp?v=1", width: 600, height: 202 },
  "connected": { src: "/brand-logos/connected.webp?v=1", width: 600, height: 241 },
  "cookies": { src: "/brand-logos/cookies.webp?v=1", width: 600, height: 242 },
  "dank": { src: "/brand-logos/dank.webp?v=1", width: 382, height: 178 },
  "devour": { src: "/brand-logos/devour.webp?v=3-full-colour", width: 1304, height: 876 },
  "doja": { src: "/brand-logos/doja.webp?v=1", width: 396, height: 300 },
  "don-merfos": { src: "/brand-logos/don-merfos.webp?v=1", width: 600, height: 240 },
  "dubz-garden": { src: "/brand-logos/dubz-garden.webp?v=1", width: 381, height: 300 },
  "emerald-sky": { src: "/brand-logos/emerald-sky.webp?v=1", width: 304, height: 300 },
  "fiya-farmer": { src: "/brand-logos/fiya-farmer.webp?v=1", width: 307, height: 300 },
  "flavorade": { src: "/brand-logos/flavorade.webp?v=1", width: 600, height: 228 },
  "froot": { src: "/brand-logos/froot.webp?v=1", width: 496, height: 300 },
  "highatus": { src: "/brand-logos/highatus.webp?v=1", width: 600, height: 220 },
  "jeeter": { src: "/brand-logos/jeeter.webp?v=1", width: 600, height: 288 },
  "kanha": { src: "/brand-logos/kanha.webp?v=1", width: 600, height: 157 },
  "kiva": { src: "/brand-logos/kiva.webp?v=1", width: 600, height: 179 },
  "lumpys": { src: "/brand-logos/lumpys.webp?v=1", width: 600, height: 259 },
  "motley-terpz": { src: "/brand-logos/motley-terpz.webp?v=1", width: 430, height: 187 },
  "muha-meds": { src: "/brand-logos/muha-meds.webp?v=1", width: 350, height: 300 },
  "nameless": { src: "/brand-logos/nameless.webp?v=1", width: 600, height: 184 },
  "originals": { src: "/brand-logos/originals.webp?v=1", width: 300, height: 300 },
  "pacific-stone": { src: "/brand-logos/pacific-stone.webp?v=2-full-colour", width: 1748, height: 421 },
  "pearl-pharma": { src: "/brand-logos/pearl-pharma.webp?v=1", width: 235, height: 300 },
  "plugplay": { src: "/brand-logos/plugplay.webp?v=1", width: 397, height: 300 },
  "preferred-gardens": { src: "/brand-logos/preferred-gardens.webp?v=1", width: 600, height: 126 },
  "raw-garden": { src: "/brand-logos/raw-garden.webp?v=1", width: 542, height: 300 },
  "sherbinskis": { src: "/brand-logos/sherbinskis.webp?v=2", width: 1761, height: 165 },
  "sluggers": { src: "/brand-logos/sluggers.webp?v=1", width: 600, height: 202 },
  "space-club": { src: "/brand-logos/space-club.webp?v=1", width: 299, height: 300 },
  "stiiizy": { src: "/brand-logos/stiiizy.webp?v=1", width: 587, height: 300 },
  "superdope": { src: "/brand-logos/superdope.webp?v=1", width: 427, height: 300 },
  "teds-budz": { src: "/brand-logos/teds-budz.webp?v=1", width: 304, height: 300 },
  "turn": { src: "/brand-logos/turn.webp?v=1", width: 600, height: 287 },
  "uncle-arnies": { src: "/brand-logos/uncle-arnies.webp?v=1", width: 428, height: 300 },
  "west-coast-cure": { src: "/brand-logos/west-coast-cure.webp?v=1", width: 385, height: 300 },
  "wizard-trees": { src: "/brand-logos/wizard-trees.webp?v=1", width: 351, height: 300 },
  "wyld": { src: "/brand-logos/wyld.webp?v=1", width: 600, height: 164 },
}

// Small copies (public/brand-logos/avatar, written by scripts/generate-brand-avatar-logos.mjs) of every logo file
// over 20 KB, for the round mark on a brand page only: it loads its file directly at first paint and shows it in a
// 112 x 80 CSS px box, so a copy fits inside 224 x 160. Same artwork, only resized. Cards keep the full files.
export const brandAvatarLogos: Readonly<Record<string, BrandLogo>> = {
  "buddah-bear": { src: "/brand-logos/avatar/buddah-bear.webp?v=1", width: 189, height: 160 },
  "cali-kush-farms": { src: "/brand-logos/avatar/cali-kush-farms.webp?v=1", width: 224, height: 136 },
  "devour": { src: "/brand-logos/avatar/devour.webp?v=1", width: 224, height: 150 },
  "don-merfos": { src: "/brand-logos/avatar/don-merfos.webp?v=1", width: 224, height: 90 },
  "dubz-garden": { src: "/brand-logos/avatar/dubz-garden.webp?v=1", width: 203, height: 160 },
  "fiya-farmer": { src: "/brand-logos/avatar/fiya-farmer.webp?v=1", width: 164, height: 160 },
  "lumpys": { src: "/brand-logos/avatar/lumpys.webp?v=1", width: 224, height: 97 },
  "pacific-stone": { src: "/brand-logos/avatar/pacific-stone.webp?v=1", width: 224, height: 54 },
  "space-club": { src: "/brand-logos/avatar/space-club.webp?v=1", width: 159, height: 160 },
  "teds-budz": { src: "/brand-logos/avatar/teds-budz.webp?v=1", width: 162, height: 160 },
  "uncle-arnies": { src: "/brand-logos/avatar/uncle-arnies.webp?v=1", width: 224, height: 157 },
}

/** The file the brand page's round mark loads: the small copy when one exists, else the logo itself. */
export function getBrandAvatarLogo(slug: string): BrandLogo | undefined {
  const logo = getBrandLogo(slug)
  if (!logo) return undefined
  return Object.prototype.hasOwnProperty.call(brandAvatarLogos, slug) ? brandAvatarLogos[slug] : logo
}

export function getBrandLogo(slug: string): BrandLogo | undefined {
  return Object.prototype.hasOwnProperty.call(brandLogos, slug) ? brandLogos[slug] : undefined
}
