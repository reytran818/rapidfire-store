"use client"

import { Dialog } from "@headlessui/react"
import { dur, ease, prefersReducedMotion } from "@lib/motion/tokens"
import { clsx as clx } from "clsx"
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { OverlayHeader } from "./header"
import OverlayMessages from "./messages"
import type { OverlayProps } from "./index"

type Snap = "full" | "half"

/** Sheet height by overlay size; "sheet" (filters) already is a partial-height panel. */
const HEIGHT: Record<NonNullable<OverlayProps["size"]>, string> = {
  product: "h-[calc(100dvh-var(--rf-sheet-gap))]",
  bag: "h-[calc(100dvh-var(--rf-sheet-gap))]",
  sm: "h-[calc(100dvh-var(--rf-sheet-gap))]",
  sheet: "h-[min(82dvh,calc(100dvh-72px))]",
}

const HALF = 0.5
/** How far ahead of the finger the sheet "coasts": velocity (px/ms) times this. */
const COAST_MS = 300
const SAMPLE_WINDOW_MS = 100
const TAP_SLOP = 6
const PULL_SLOP = 4

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value))

/** Nearest scrollable ancestor of `el` inside `root` (the sheet's scroll area), or null. */
const scrollParent = (el: Element | null, root: HTMLElement) => {
  let node: Element | null = el
  while (node && node !== root) {
    if (node instanceof HTMLElement) {
      const overflowY = getComputedStyle(node).overflowY
      if ((overflowY === "auto" || overflowY === "scroll") && node.scrollHeight > node.clientHeight) {
        return node
      }
    }
    node = node.parentElement
  }
  return null
}

/**
 * Bottom sheet for phones (below 768px). Built on Headless UI's Dialog, so it
 * keeps the dialog role, focus trap, Escape, outside-click close and the scroll
 * lock; the open state is still a URL param, so the browser Back button and the
 * Android back gesture close it. On top of that:
 *  - drag the handle (mouse, pen or finger) or pull down from the top of the
 *    content to move it; the backdrop's opacity follows the position;
 *  - velocity aware: where it lands is chosen from the release position plus
 *    the coasting distance, so a flick dismisses and a slow drag snaps;
 *  - two snap points, full and half (and closed). At half the content does not
 *    scroll: a pull up expands it;
 *  - the page's scroll position is restored when it closes.
 * Only transform and opacity change. Reduced motion skips the animations.
 */
export default function SheetOverlay({
  open,
  onClose,
  size = "sm",
  title,
  label,
  bare,
  typing,
  children,
  className,
  "data-testid": testId,
}: OverlayProps) {
  const [mounted, setMounted] = useState(open)
  const [snap, setSnap] = useState<Snap>("full")
  const panelRef = useRef<HTMLDivElement>(null)
  const [panelElement, setPanelElement] = useState<HTMLDivElement | null>(null)
  const backdropRef = useRef<HTMLDivElement>(null)
  const pos = useRef({ y: 0, target: 0, snap: "full" as Snap, closing: false })
  const animations = useRef<Animation[]>([])
  const pageScroll = useRef(0)

  const height = () => panelRef.current?.offsetHeight || 1

  const apply = useCallback((y: number) => {
    const panel = panelRef.current
    const backdrop = backdropRef.current
    if (!panel) return
    const h = panel.offsetHeight || 1
    const clamped = clamp(y, 0, h)
    pos.current.y = clamped
    panel.style.transform = `translate3d(0, ${clamped}px, 0)`
    // Backdrop opacity is tied to drag progress: 1 at full, 0 when closed.
    if (backdrop) backdrop.style.opacity = String(1 - clamped / h)
  }, [])

  /** Animates to `target` (px from the top snap). Resolves when it has settled. */
  const animateTo = useCallback(
    (target: number, velocity = 0): Promise<void> => {
      const panel = panelRef.current
      const backdrop = backdropRef.current
      if (!panel) return Promise.resolve()
      const h = panel.offsetHeight || 1
      const from = pos.current.y
      pos.current.target = target
      animations.current.forEach((a) => a.cancel())
      animations.current = []
      if (prefersReducedMotion() || from === target) {
        apply(target)
        return Promise.resolve()
      }
      const distance = Math.abs(target - from)
      const fastest = dur("fast")
      const browsing = size === "product" && process.env.NEXT_PUBLIC_DEMO_MODE === "true" &&
        !document.querySelector('[data-rf-arcade-route="1"]')
      const slowest = dur(target === h ? "fast" : browsing ? "slow" : "base")
      const duration = velocity
        ? clamp(distance / Math.abs(velocity), fastest, slowest)
        : slowest
      const easing = ease("spring")
      const panelAnim = panel.animate(
        [
          { transform: `translate3d(0, ${from}px, 0)` },
          { transform: `translate3d(0, ${target}px, 0)` },
        ],
        { duration, easing, fill: "both" }
      )
      animations.current.push(panelAnim)
      if (backdrop) {
        animations.current.push(
          backdrop.animate(
            [{ opacity: 1 - from / h }, { opacity: 1 - target / h }],
            { duration, easing, fill: "both" }
          )
        )
      }
      return panelAnim.finished.then(
        () => {
          apply(target)
          animations.current.forEach((a) => a.cancel())
          animations.current = []
        },
        () => {}
      )
    },
    [apply, size]
  )

  // A preference change also cancels motion already in progress.
  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)")
    const settle = () => {
      if (!media.matches) return
      animations.current.forEach((animation) => animation.cancel())
      animations.current = []
      apply(pos.current.target)
    }
    media.addEventListener("change", settle)
    return () => {
      media.removeEventListener("change", settle)
      animations.current.forEach((animation) => animation.cancel())
    }
  }, [apply])

  const goTo = useCallback(
    (s: Snap, velocity = 0) => {
      pos.current.snap = s
      setSnap(s)
      return animateTo(s === "full" ? 0 : height() * HALF, velocity)
    },
    [animateTo]
  )

  const dismiss = useCallback(
    async (velocity = 0) => {
      if (pos.current.closing) return
      pos.current.closing = true
      await animateTo(height(), velocity)
      onClose()
    },
    [animateTo, onClose]
  )

  /** Chooses full / half / closed from where the finger let go and how fast it was moving. */
  const release = useCallback(
    (velocity: number) => {
      const h = height()
      const projected = pos.current.y + velocity * COAST_MS
      const candidates: { y: number; to: Snap | "closed" }[] = [
        { y: 0, to: "full" },
        { y: h * HALF, to: "half" },
        { y: h, to: "closed" },
      ]
      const best = candidates.reduce((a, b) =>
        Math.abs(b.y - projected) < Math.abs(a.y - projected) ? b : a
      )
      if (best.to === "closed") void dismiss(velocity)
      else void goTo(best.to, velocity)
    },
    [dismiss, goTo]
  )

  // A cold dialog portal can attach after layout effects have run. Start the
  // entrance from the real panel ref, once its height and backdrop exist.
  const attachPanel = useCallback((panel: HTMLDivElement | null) => {
    panelRef.current = panel
    setPanelElement(panel)
    if (!panel) return
    pos.current.closing = false
    pageScroll.current = window.scrollY
    const morphing = document.documentElement.dataset.rfVtActive === "1"
    apply(morphing ? 0 : height())
    pos.current.snap = "full"
    setSnap("full")
    if (!morphing) void animateTo(0)
  }, [apply, animateTo])

  // What the effect below changes is drawn after the tap. A sheet to type in has to be there before (see ./first-field).
  useLayoutEffect(() => { if (open && typing) setMounted(true) }, [open, typing])

  // The open state follows the URL: mount on open, slide out then unmount on close.
  useEffect(() => {
    if (open) {
      setMounted(true)
      return
    }
    if (!mounted) return
    if (pos.current.closing) {
      setMounted(false)
      return
    }
    pos.current.closing = true
    void animateTo(height()).then(() => setMounted(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // Restore the page scroll position once the sheet is gone.
  useEffect(() => {
    if (mounted) return
    const saved = pageScroll.current
    if (saved > 0 && Math.abs(window.scrollY - saved) > 1) {
      window.scrollTo({ top: saved, behavior: "instant" as ScrollBehavior })
    }
  }, [mounted])

  // Finger drags on the content: pull down from the top of the scroll area.
  useEffect(() => {
    const panel = panelElement
    if (!mounted || !panel) return
    let tracking = false
    let dragging = false
    let startY = 0
    let startX = 0
    let startSheetY = 0
    let scroller: HTMLElement | null = null
    let inRail = false
    let samples: { y: number; t: number }[] = []

    const onStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        tracking = false
        return
      }
      const touch = event.touches[0]
      tracking = true
      dragging = false
      startY = touch.clientY
      startX = touch.clientX
      startSheetY = pos.current.y
      samples = [{ y: touch.clientY, t: performance.now() }]
      const target = event.target as Element
      scroller = scrollParent(target, panel)
      inRail = !!target.closest?.(".snap-rail, [data-no-sheet-drag]")
    }

    const onMove = (event: TouchEvent) => {
      if (!tracking) return
      const touch = event.touches[0]
      const dy = touch.clientY - startY
      const dx = touch.clientX - startX
      samples.push({ y: touch.clientY, t: performance.now() })
      if (!dragging) {
        if (inRail && Math.abs(dx) > Math.abs(dy)) {
          tracking = false
          return
        }
        const atTop = !scroller || scroller.scrollTop <= 0
        const notFull = pos.current.snap !== "full"
        const pullDown = dy > PULL_SLOP && (atTop || notFull)
        const pullUp = dy < -PULL_SLOP && notFull
        if (!pullDown && !pullUp) return
        dragging = true
        animations.current.forEach((a) => a.cancel())
        animations.current = []
        startY = touch.clientY
        startSheetY = pos.current.y
        return
      }
      if (event.cancelable) event.preventDefault()
      apply(startSheetY + (touch.clientY - startY))
    }

    const onEnd = () => {
      if (dragging) {
        const now = performance.now()
        const recent = samples.filter((s) => now - s.t <= SAMPLE_WINDOW_MS)
        const first = recent[0] ?? samples[0]
        const last = samples[samples.length - 1]
        const elapsed = Math.max(1, last.t - first.t)
        release((last.y - first.y) / elapsed)
      }
      tracking = false
      dragging = false
    }

    panel.addEventListener("touchstart", onStart, { passive: true })
    panel.addEventListener("touchmove", onMove, { passive: false })
    panel.addEventListener("touchend", onEnd)
    panel.addEventListener("touchcancel", onEnd)
    return () => {
      panel.removeEventListener("touchstart", onStart)
      panel.removeEventListener("touchmove", onMove)
      panel.removeEventListener("touchend", onEnd)
      panel.removeEventListener("touchcancel", onEnd)
    }
  }, [mounted, panelElement, apply, release])

  // Handle drags (mouse, pen and finger all arrive as pointer events).
  const handleDrag = useRef<{
    id: number
    startY: number
    startSheetY: number
    moved: boolean
    samples: { y: number; t: number }[]
  } | null>(null)

  const onHandleDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return
    event.currentTarget.setPointerCapture(event.pointerId)
    animations.current.forEach((a) => a.cancel())
    animations.current = []
    handleDrag.current = {
      id: event.pointerId,
      startY: event.clientY,
      startSheetY: pos.current.y,
      moved: false,
      samples: [{ y: event.clientY, t: performance.now() }],
    }
  }
  const onHandleMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = handleDrag.current
    if (!drag || drag.id !== event.pointerId) return
    const dy = event.clientY - drag.startY
    if (!drag.moved && Math.abs(dy) < TAP_SLOP) return
    drag.moved = true
    drag.samples.push({ y: event.clientY, t: performance.now() })
    apply(drag.startSheetY + dy)
  }
  const onHandleUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = handleDrag.current
    if (!drag || drag.id !== event.pointerId) return
    handleDrag.current = null
    if (!drag.moved) {
      // A tap on the handle toggles between half and full.
      void goTo(pos.current.snap === "full" ? "half" : "full")
      return
    }
    const now = performance.now()
    const recent = drag.samples.filter((s) => now - s.t <= SAMPLE_WINDOW_MS)
    const first = recent[0] ?? drag.samples[0]
    const last = drag.samples[drag.samples.length - 1]
    release((last.y - first.y) / Math.max(1, last.t - first.t))
  }

  const handleClose = useCallback(() => {
    if (open) void dismiss()
  }, [open, dismiss])

  if (!mounted) return null

  return (
    <Dialog
      open
      onClose={handleClose}
      className="relative z-overlay"
      aria-label={title ? undefined : label}
    >
      <div
        ref={backdropRef}
        className="rf-sheet-backdrop fixed inset-0 bg-overlay"
        style={{ opacity: 0 }}
        aria-hidden
      />
      <div className="fixed inset-0 flex items-end justify-center">
        <Dialog.Panel
          ref={attachPanel}
          data-testid={testId}
          data-rf-overlay={size}
          data-rf-arcade={size === "bag" || size === "sm" ? "1" : undefined}
          data-snap={snap}
          data-sheet
          style={{ transform: "translate3d(0, 100%, 0)" }}
          className={clx(
            "rf-sheet relative flex w-full flex-col overflow-hidden rounded-t-modal bg-panel-raised",
            HEIGHT[size],
            className
          )}
        >
          <div
            className="flex min-h-7 shrink-0 cursor-grab touch-none items-center justify-center active:cursor-grabbing"
            data-testid="sheet-handle"
            onPointerDown={onHandleDown}
            onPointerMove={onHandleMove}
            onPointerUp={onHandleUp}
            onPointerCancel={onHandleUp}
            aria-hidden
          >
            <span className="min-h-1 w-10 rounded-chip bg-hairline-strong" />
          </div>
          {!bare && <OverlayHeader title={title} onClose={handleClose} compact />}
          {children}
        </Dialog.Panel>
      </div>
      <OverlayMessages />
    </Dialog>
  )
}
