import type { StrainType } from "./types"

/**
 * Source data holds loose values ("indica-leaning", "balanced-hybrid", "-",
 * null). Collapse them into the four types the storefront filters on (same
 * rule as the storefront's normalizeStrain).
 */
export function normalizeStrain(raw?: string | null): StrainType | null {
  const value = (raw ?? "").toLowerCase().trim()
  if (value.includes("indica")) return "indica"
  if (value.includes("sativa")) return "sativa"
  if (value.includes("hybrid")) return "hybrid"
  if (value.includes("cbd")) return "cbd"
  return null
}

const UPPERCASE_WORDS = new Set(["aa", "aaa", "aaaa", "a", "thc", "cbd", "cbx"])

/** "rare-jars" -> "Rare Jars", "aaa" -> "AAA" */
export function prettifySlug(slug?: string | null): string {
  if (!slug) return ""
  return slug
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) =>
      UPPERCASE_WORDS.has(word.toLowerCase())
        ? word.toUpperCase()
        : word.charAt(0).toUpperCase() + word.slice(1)
    )
    .join(" ")
}

export function cleanTier(raw?: string | null): string | null {
  const value = (raw ?? "").trim()
  return value && value !== "-" ? value : null
}

export function toNumber(value: unknown): number | null {
  const n = typeof value === "string" ? Number(value) : (value as number)
  return typeof n === "number" && Number.isFinite(n) ? n : null
}

export function daysBetween(later: number, earlier: number): number {
  return Math.max(0, (later - earlier) / 86_400_000)
}

export function toTime(value: string | Date | null | undefined): number {
  if (!value) return 0
  const t = value instanceof Date ? value.getTime() : Date.parse(value)
  return Number.isFinite(t) ? t : 0
}

/** Stable alphabetical tie-break (locale independent). */
export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}
