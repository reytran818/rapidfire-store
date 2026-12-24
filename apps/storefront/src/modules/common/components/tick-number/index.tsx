"use client"

import { dur, prefersReducedMotion } from "@lib/motion/tokens"
import { useEffect, useRef, useState } from "react"

type TickNumberProps = {
  value: number
  format: (value: number) => string
  className?: string
}

/**
 * A number that counts to its new value (the bag total ticking up). The
 * visible text animates for one `base` duration; screen readers get the final
 * value only. Text changes, so nothing here touches layout properties.
 */
export default function TickNumber({ value, format, className }: TickNumberProps) {
  const [shown, setShown] = useState(value)
  const current = useRef(value)

  useEffect(() => {
    if (prefersReducedMotion() || current.current === value) {
      current.current = value
      setShown(value)
      return
    }
    const from = current.current
    const duration = dur("base")
    const start = performance.now()
    let frame = 0
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / duration)
      const eased = 1 - Math.pow(1 - t, 3)
      current.current = from + (value - from) * eased
      setShown(current.current)
      if (t < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [value])

  return (
    <span className={className ? `relative ${className}` : "relative"}>
      <span aria-hidden>{format(shown)}</span>
      <span className="sr-only">{format(value)}</span>
    </span>
  )
}
