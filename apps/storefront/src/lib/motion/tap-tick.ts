"use client"

import { haptic, isCoarsePointer, prefersReducedMotion } from "./tokens"

let toggle: HTMLLabelElement | undefined

/**
 * The tick of a choice or a press in checkout. Android vibrates (`haptic`). Safari cannot, but an iPhone ticks when a switch is
 * flipped, one that a script flips during a tap included. That switch is out of sight and out of reach, and its click ends here: it
 * is no press of the shopper. A file of its own, because the catalog pages share `haptic` and have no room for this.
 */
export function tapTick() {
  if (typeof navigator.vibrate === "function") return haptic()
  if (!("switch" in HTMLInputElement.prototype) || prefersReducedMotion() || !isCoarsePointer()) return
  if (!toggle) {
    toggle = document.createElement("label")
    toggle.setAttribute("aria-hidden", "true")
    toggle.style.cssText = "position:fixed;left:-9999px;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none"
    const input = document.createElement("input")
    input.type = "checkbox"
    input.tabIndex = -1
    input.setAttribute("switch", "")
    toggle.append(input)
    for (const type of ["click", "input", "change"]) toggle.addEventListener(type, (event) => event.stopPropagation())
  }
  if (!toggle.isConnected) document.body.append(toggle)
  const before = document.activeElement
  toggle.click()
  // Safari moves the focus to the switch along with the click. It goes back to where the shopper is.
  const now = document.activeElement
  if (!(now instanceof HTMLElement) || !toggle.contains(now)) return
  if (before instanceof HTMLElement && before !== document.body) before.focus({ preventScroll: true })
  else now.blur()
}
