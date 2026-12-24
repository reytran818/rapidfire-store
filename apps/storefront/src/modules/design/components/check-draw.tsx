"use client"

import { haptic } from "@lib/motion/tokens"
import { useEffect } from "react"

/**
 * A check mark that draws itself in (stroke-dashoffset animation, tokens and
 * reduced motion in globals.css). Used for the short confirmations: promo
 * applied, age verified, order placed. `tick` also gives a haptic tick on
 * Android when it appears.
 */
export default function CheckDraw({
  size = 20,
  tick = false,
  className,
}: {
  size?: number
  tick?: boolean
  className?: string
}) {
  useEffect(() => {
    if (tick) haptic()
  }, [tick])
  return (
    <svg
      className={`rf-check ${className ?? ""}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable={false}
    >
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </svg>
  )
}
