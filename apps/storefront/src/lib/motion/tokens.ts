"use client"

/**
 * Reads the motion tokens (motion.tokens.js) that tailwind.config.js exposes as
 * CSS variables (--rf-dur-*, --rf-ease-*), so script-driven animation uses the
 * same durations and easings as CSS. Never hard-code milliseconds in a component.
 */
export type DurationToken = "instant" | "fast" | "base" | "slow" | "long"
export type EasingToken = "standard" | "enter" | "exit" | "spring"

const FALLBACK_DUR: Record<DurationToken, number> = {
  instant: 100,
  fast: 150,
  base: 200,
  slow: 280,
  long: 450,
}
const FALLBACK_EASE: Record<EasingToken, string> = {
  standard: "cubic-bezier(0.2, 0, 0, 1)",
  enter: "cubic-bezier(0, 0, 0.2, 1)",
  exit: "cubic-bezier(0.4, 0, 1, 1)",
  spring: "cubic-bezier(0.22, 1, 0.36, 1)",
}

const durCache = new Map<DurationToken, number>()
const easeCache = new Map<EasingToken, string>()

/** Duration in milliseconds. */
export function dur(name: DurationToken): number {
  const hit = durCache.get(name)
  if (hit !== undefined) return hit
  let value = FALLBACK_DUR[name]
  if (typeof document !== "undefined") {
    const raw = getComputedStyle(document.documentElement)
      .getPropertyValue(`--rf-dur-${name}`)
      .trim()
    const parsed = Number.parseFloat(raw)
    if (Number.isFinite(parsed)) value = raw.endsWith("ms") ? parsed : parsed * 1000
  }
  durCache.set(name, value)
  return value
}

export function ease(name: EasingToken): string {
  const hit = easeCache.get(name)
  if (hit) return hit
  let value = FALLBACK_EASE[name]
  if (typeof document !== "undefined") {
    const raw = getComputedStyle(document.documentElement)
      .getPropertyValue(`--rf-ease-${name}`)
      .trim()
    if (raw) value = raw
  }
  easeCache.set(name, value)
  return value
}

/** True when the visitor asked for reduced motion: every animation must collapse to an instant state change. */
export const prefersReducedMotion = () =>
  typeof window !== "undefined" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches

/** Phones and tablets with a touch screen as the primary pointer. */
export const isCoarsePointer = () =>
  typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches

/**
 * Haptic tick (Android only: iOS has no web haptics). Off under reduced motion
 * and on devices without a touch screen.
 */
export function haptic(ms = 10) {
  try {
    if (prefersReducedMotion() || !isCoarsePointer()) return
    navigator.vibrate?.(ms)
  } catch {
    // vibrate can throw in some embedded browsers
  }
}
