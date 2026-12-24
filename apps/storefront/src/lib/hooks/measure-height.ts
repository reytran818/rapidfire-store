import { useEffect, useState } from "react"

/**
 * Publishes an element's rendered height on the root as `name` (px), kept current by a ResizeObserver.
 * Returns the cleanup that disconnects the observer and removes the property. Without ResizeObserver
 * nothing is published, so the CSS fallback (a rem token) applies.
 *
 * `name` must be a `-measured` property that no bar minimum reads: a bar that set its own minimum
 * from its measured size would lock in its first measurement and never shrink or scale with the text.
 */
export function observeHeight(node: HTMLElement, name: string): () => void {
  if (typeof ResizeObserver === "undefined") return () => {}
  const root = document.documentElement
  const sync = () => root.style.setProperty(name, `${node.offsetHeight}px`)
  sync()
  const observer = new ResizeObserver(sync)
  observer.observe(node)
  return () => {
    observer.disconnect()
    root.style.removeProperty(name)
  }
}

/** A callback ref that measures the element it is attached to (see observeHeight). */
export function useMeasuredHeight<T extends HTMLElement>(name: string) {
  const [node, setNode] = useState<T | null>(null)
  useEffect(() => (node ? observeHeight(node, name) : undefined), [node, name])
  return setNode
}
