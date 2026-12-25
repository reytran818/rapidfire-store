import { dur, ease, prefersReducedMotion } from "./tokens"

/** The bag tab (phones) or the header bag button (desktop): whichever is on screen. */
const findTarget = (): HTMLElement | null => {
  // The tab bar's bag is the target on phones; the header button elsewhere.
  const candidates = [
    ...Array.from(document.querySelectorAll<HTMLElement>('[data-bag-target="tab"]')),
    ...Array.from(
      document.querySelectorAll<HTMLElement>("[data-bag-target]:not([data-bag-target='tab'])")
    ),
  ]
  for (const el of candidates) {
    const rect = el.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== "hidden") {
      return el
    }
  }
  return null
}

/**
 * A small copy of the product photo leaves `source` and arcs into the bag
 * tab/icon, shrinking as it goes. Transform and opacity only, via the Web
 * Animations API. Resolves when it lands (or immediately when there is nothing
 * to animate or the visitor prefers reduced motion), so the caller can bump
 * the bag count on arrival. Loaded lazily on the first add (dynamic import).
 */
export async function flyToBag(
  source: Element | null | undefined,
  src: string | null | undefined
): Promise<void> {
  if (!source || !src || prefersReducedMotion()) return
  const target = findTarget()
  if (!target) return

  const from = source.getBoundingClientRect()
  const to = target.getBoundingClientRect()
  if (from.width === 0 || from.height === 0) return

  const size = Math.min(64, from.width, from.height)
  const startX = from.left + from.width / 2 - size / 2
  const startY = from.top + from.height / 2 - size / 2
  const endX = to.left + to.width / 2 - size / 2
  const endY = to.top + to.height / 2 - size / 2
  // The arc peaks above both ends, a little toward the target.
  const lift = Math.max(48, Math.abs(endY - startY) * 0.25)
  const midX = startX + (endX - startX) * 0.55
  const midY = Math.min(startY, endY) - lift

  const el = document.createElement("img")
  // The photo on screen is loaded already. `src` is the original, often close to a megabyte for these 64 pixels.
  el.src = source.querySelector("img")?.currentSrc || src
  el.alt = ""
  el.setAttribute("aria-hidden", "true")
  el.decoding = "async"
  Object.assign(el.style, {
    position: "fixed",
    left: "0",
    top: "0",
    width: `${size}px`,
    height: `${size}px`,
    objectFit: "scale-down",
    borderRadius: "var(--rf-radius-tile)",
    background: "oklch(var(--rf-panel-raised))",
    zIndex: "var(--rf-z-toast)",
    pointerEvents: "none",
    willChange: "transform, opacity",
  })
  document.body.appendChild(el)

  try {
    const animation = el.animate(
      [
        { transform: `translate3d(${startX}px, ${startY}px, 0) scale(1)`, opacity: 1, offset: 0 },
        { transform: `translate3d(${midX}px, ${midY}px, 0) scale(0.75)`, opacity: 1, offset: 0.5 },
        { transform: `translate3d(${endX}px, ${endY}px, 0) scale(0.25)`, opacity: 0.5, offset: 1 },
      ],
      { duration: dur("long"), easing: ease("spring"), fill: "forwards" }
    )
    await animation.finished
  } catch {
    // cancelled (navigation): nothing to do
  } finally {
    el.remove()
  }
}
