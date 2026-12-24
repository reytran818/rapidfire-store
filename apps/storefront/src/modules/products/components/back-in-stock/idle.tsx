/**
 * The idle look of the compact back-in-stock request on a product card. It has no code of its own beyond this markup, so
 * the card can render it in the server HTML and while the request's chunk loads, with exactly the box the real button
 * has, so nothing shifts when the chunk arrives. A native button draws its text at font width 100% while a div inherits
 * the page's 112% (docs/tech-debt.md item 22), which wrapped the twin one line earlier than the button; the class pins
 * 100% so both break the same way. Keep it identical to the compact button in ./index.tsx; idle.browser.spec.mjs compares
 * the two heights in a browser at card widths from 136 to 216 px.
 */
export const COMPACT_REQUEST_CLASS =
  "flex min-h-11 w-full items-center justify-center rounded-btn border border-hairline-strong bg-panel px-3 py-2 text-center font-display text-tile-meta font-bold text-fg [font-stretch:100%]"

export const REQUEST_LABEL = "Email me when it's back"

export default function BackInStockIdle() {
  return (
    <div aria-hidden className={COMPACT_REQUEST_CLASS}>
      {REQUEST_LABEL}
    </div>
  )
}
