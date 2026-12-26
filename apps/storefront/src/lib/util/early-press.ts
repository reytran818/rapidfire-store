/**
 * A press on a button whose script has not arrived. The server sends every page complete, so on a slow phone a button shows
 * a second or two before anything listens to it. React wakes a part of the page up on the spot when its script is there, and
 * drops the press without a word when it is not: "Add to cart" did nothing. This notices a press that nobody took, dims the
 * button and presses it again as soon as somebody does. Presses are done in the order they were made, each of them once.
 *
 * "Add to cart" may have become "- 2 +" by then, because the cart holds the product already, or have been drawn anew for another
 * size. Both the button and the "+" carry data-again: the press goes to the one that stands there now.
 *
 * Links and forms with an action need no help: the browser follows a link, and React repeats such a form. A form without an
 * action only has a handler. When that is not there yet the browser would load the page again with the fields in its address,
 * a name or an email among them, so the browser never sends such a form itself. The 21+ button has its own script (age-gate-boot.ts).
 *
 * Runs as text in the root layout's <head>, before every other script: self-contained, in syntax every phone knows.
 */
export function keepEarlyPresses() {
  type Kept = { button: HTMLButtonElement; parent: Element | null; until: number; dim: Animation | null }
  const patience = 15000
  const kept: Kept[] = []
  let press: { button: HTMLButtonElement; taken: boolean } | null = null
  let repeating = false
  let timer = 0
  let rest = 0

  // React puts its props on every element it has worked on. It may still wait for another script before it takes a press there.
  const awake = (button: HTMLButtonElement) => Object.keys(button).some((key) => key.indexOf("__reactProps$") === 0)
  const placeOf = (button: HTMLButtonElement) => kept.findIndex((k) => k.button === button)
  const release = (index: number) => {
    const { dim } = kept[index]
    if (dim) dim.cancel()
    kept.splice(index, 1)
  }
  const keep = (button: HTMLButtonElement, parent: Element | null) => {
    if (placeOf(button) >= 0) return
    // An animation, not an attribute: React compares the page with what the server sent.
    const dim = button.animate ? button.animate([{ opacity: 0.6 }, { opacity: 0.6 }], patience) : null
    kept.push({ button, parent, until: Date.now() + patience, dim })
    if (!timer) timer = window.setInterval(round, 50)
  }
  const follow = (one: Kept) => {
    if (one.parent && !one.button.isConnected && one.button.hasAttribute("data-again")) {
      one.button = one.parent.querySelector<HTMLButtonElement>("[data-again]") || one.button
    }
  }
  /** Presses a waiting button again and says whether somebody took it. */
  const repeat = (one: Kept) => {
    follow(one)
    const again = { button: one.button, taken: false }
    press = again
    repeating = true
    one.button.click()
    repeating = false
    return again.taken
  }

  // One press per round, the oldest first: React has to draw a chosen size before "Add to cart" is pressed.
  function round() {
    for (let i = kept.length - 1; i >= 0; i--) {
      follow(kept[i])
      const { button, until } = kept[i]
      // A button that turns out to be switched off has given its answer. Pressed seconds later, it could place an order.
      if (!button.isConnected || Date.now() > until || (button.disabled && awake(button))) release(i)
    }
    const ready = kept.filter(({ button }) => awake(button))
    // Every try makes React draw that part again, too much work for a slow phone at 50 ms.
    if (ready.length > 0 && Date.now() >= rest && !ready.some(repeat)) rest = Date.now() + 500
    if (kept.length === 0) {
      clearInterval(timer)
      timer = 0
    }
  }

  window.addEventListener("click", (event) => {
    if (repeating) return
    press = null
    const target = event.target as Element | null
    const button = target && target.closest ? target.closest("button") : null
    if (!button || button.disabled || button.id === "age-gate-confirm") return
    if (button.form && button.type === "submit" && button.form.hasAttribute("action")) return
    // The script can arrive between two rounds, and this press would overtake the ones that wait: a size chosen before it. The
    // first of them that is taken goes now, and this one waits until React has drawn what it changed.
    const place = placeOf(button)
    const parent = button.parentElement
    if (kept.slice(0, place < 0 ? kept.length : place).some(repeat)) {
      event.preventDefault()
      event.stopImmediatePropagation()
      keep(button, parent)
      return
    }
    const now = { button, taken: false }
    press = now
    setTimeout(() => { if (!now.taken) keep(button, parent) }, 0)
  }, true)

  // React listens on the document and stops a press there that it cannot handle yet. One that gets down to the root element was
  // taken, unless React has not started at all, or woke the part up for this press and put something else in the button's place:
  // it takes its props back from a button it removes. It also counts for the press that waits on the same button.
  document.documentElement.addEventListener("click", () => {
    if (!press || !awake(press.button)) return
    press.taken = true
    const place = placeOf(press.button)
    if (place >= 0) release(place)
  }, true)

  window.addEventListener("submit", (event) => {
    if (!(event.target as HTMLFormElement).hasAttribute("action")) event.preventDefault()
  }, true)
}

export const EARLY_PRESS_BOOT = `(${keepEarlyPresses.toString()})()`
