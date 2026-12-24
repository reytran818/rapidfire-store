import { dur, prefersReducedMotion } from "./tokens"

export type TransitionKind = "push" | "pop" | "fade"

type DocWithVT = Document & {
  startViewTransition?: (cb: () => void | Promise<void>) => {
    finished: Promise<void>
    ready: Promise<void>
    updateCallbackDone: Promise<void>
  }
}

export const supportsViewTransitions = () =>
  typeof document !== "undefined" &&
  typeof (document as DocWithVT).startViewTransition === "function"

const canAnimate = () => supportsViewTransitions() && !prefersReducedMotion()

/** A skipped transition (another one started, the tab hid) rejects these promises; that is not an error. */
const quiet = (vt: { ready: Promise<void>; updateCallbackDone: Promise<void> }) => {
  vt.ready.catch(() => {})
  vt.updateCallbackDone.catch(() => {})
}

const root = () => document.documentElement

/**
 * Runs `update` inside a same-document view transition when the browser
 * supports it. `kind` selects the animation through html[data-vt] (globals.css):
 * push/pop slide (drill-down pages on phones), fade is the cross-fade. Without
 * support, or under reduced motion, `update` just runs.
 */
export function viewTransition(
  kind: TransitionKind,
  update: () => void | Promise<void>
): Promise<void> {
  if (!canAnimate()) return Promise.resolve(update())
  root().dataset.vt = kind
  const vt = (document as DocWithVT).startViewTransition!(update)
  quiet(vt)
  const clear = () => {
    delete root().dataset.vt
  }
  return vt.finished.then(clear, clear)
}

/** Resolves with the first element matching `selector`, or null after `timeout` ms. */
const waitForElement = (selector: string, timeout: number) =>
  new Promise<HTMLElement | null>((resolve) => {
    const found = () => document.querySelector<HTMLElement>(selector)
    const now = found()
    if (now) return resolve(now)
    const observer = new MutationObserver(() => {
      const el = found()
      if (el) {
        observer.disconnect()
        window.clearTimeout(timer)
        resolve(el)
      }
    })
    observer.observe(document.body, { childList: true, subtree: true })
    const timer = window.setTimeout(() => {
      observer.disconnect()
      resolve(found())
    }, timeout)
  })

const SHARED_NAME = "rf-product-image"

/**
 * Shared-element morph: the product tile's photo grows into the photo of the
 * product view. The tile image gets the view-transition-name for the "old"
 * snapshot, then the name moves to the open product view's `[data-pdp-image]`
 * for the "new" one. Falls back to a plain `open()` (the sheet's own slide or
 * the modal's fade) when unsupported, on reduced motion, or when the product
 * view has not rendered within a short wait (a cold product load).
 */
export function morphToProduct(source: HTMLElement | null, open: () => void) {
  if (!canAnimate() || !source) {
    open()
    return
  }
  source.style.viewTransitionName = SHARED_NAME
  root().dataset.vt = "fade"
  const vt = (document as DocWithVT).startViewTransition!(async () => {
    source.style.viewTransitionName = ""
    root().dataset.rfVtActive = "1"
    open()
    const target = await waitForElement('[role="dialog"] [data-pdp-image]', dur("slow"))
    if (target) target.style.viewTransitionName = SHARED_NAME
  })
  quiet(vt)
  const clear = () => {
    source.style.viewTransitionName = ""
    document
      .querySelectorAll<HTMLElement>("[data-pdp-image]")
      .forEach((el) => {
        el.style.viewTransitionName = ""
      })
    delete root().dataset.rfVtActive
    delete root().dataset.vt
  }
  void vt.finished.then(clear, clear)
}
