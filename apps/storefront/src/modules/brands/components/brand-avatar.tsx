import { getBrandAvatarLogo } from "@lib/brand-logos"

const CIRCLE = "flex aspect-square w-40 max-w-full items-center justify-center rounded-full border border-hairline-strong font-display text-display font-bold"
const CELL = "[grid-area:1/1]"
// Marks the wrapper once the whole logo has loaded; CSS then shows the logo and hides the initial. A failed logo
// never fires it, so the logo stays hidden and the initial stays: no error handler is needed.
const ONLOAD = `onload="this.parentNode.setAttribute('data-loaded','')"`
// The wrapper's state classes. The mark sits on the wrapper, outside the inner HTML, because React compares that inner
// HTML with the server's when it hydrates (development warns on a difference); the wrapper's own extra attribute is
// covered by suppressHydrationWarning, which applies to that one element only.
const SWAP = "[&[data-loaded]>img]:visible [&[data-loaded]>span]:invisible"

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!)

/**
 * The round mark on a brand page, overlapping the banner. The logo files are white marks for this black circle.
 *
 * The logo loads at once (the circle is always in the first view, and a lazy logo left a plain black circle for the
 * first seconds on a slow phone), straight from its small static file: no optimiser round trip, which on a cold
 * optimiser added a request of its own. Priority stays the browser's default, never high: the banner or the first
 * product photo is the page's largest paint and the logo must not outrank it.
 *
 * Logo files over 20 KB have a small copy for this mark (getBrandAvatarLogo); the files are cached for a year
 * (next.config.js, /brand-logos/*), so a second visit draws the logo from the cache.
 *
 * Underneath the logo, in the same grid cell, sits the brand's initial, so the circle never looks empty while the logo
 * loads or when it fails. The logo is hidden until it has fully loaded (a WebP paints progressively, which would draw
 * part of the logo over the initial); its load handler then marks the wrapper and CSS swaps the two. The handler is a
 * plain attribute in the server HTML, so it works before hydration and after a client-side navigation, and the brand
 * page ships no extra JavaScript (its route budget has a few hundred bytes to spare). Without script (or under a CSP
 * that blocks inline handlers) the initial simply stays. Both are decorative: the heading below carries the brand name.
 */
export default function BrandAvatar({ slug, name }: { slug: string; name: string }) {
  const logo = getBrandAvatarLogo(slug)
  const initial = name.charAt(0).toUpperCase()
  if (!logo) {
    return (
      <div className={`${CIRCLE} bg-panel`}>
        <span aria-hidden>{initial}</span>
      </div>
    )
  }
  const inner =
    `<span data-brand-avatar-fallback aria-hidden="true" class="${CELL} self-center justify-self-center text-white">${escapeHtml(initial)}</span>` +
    `<img data-brand-avatar-logo src="${escapeHtml(logo.src)}" width="${logo.width}" height="${logo.height}" alt="" loading="eager" decoding="async" class="${CELL} invisible block h-20 w-full object-contain" ${ONLOAD}>`
  return (
    <div className={`${CIRCLE} bg-band p-5`}>
      <div className={`grid min-h-20 w-full max-w-28 ${SWAP}`} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: inner }} />
    </div>
  )
}
