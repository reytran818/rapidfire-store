/**
 * Home slider electricity (owner direction 2026-12-05, "slider electricity").
 *
 * One switch: "subtle" or "bold". Owner chose "bold" on 2026-12-05 (owner decision 76).
 * The effect is part of the level 2 browsing layer (owner decision 60): it renders only where level 2 runs, so a live
 * build (level 1 until counsel clears it) ships no electricity markup at all.
 */
export type VoltIntensity = "subtle" | "bold"

export const HERO_VOLT_INTENSITY: VoltIntensity = "bold"

/** The intensity to render, or null when the browsing level does not include the electricity layer. */
export const heroVolt = (level: "1" | "2", intensity: VoltIntensity = HERO_VOLT_INTENSITY): VoltIntensity | null =>
  level === "2" ? intensity : null
