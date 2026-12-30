import type { CashAppConfig } from "./config"

/** A staff change of a deadline: when it was made and the value it replaced (the longest one still in play). */
export type HoursChange = { at: string; previous: number }

/**
 * The hours an order placed at `placedAt` gets. An order placed before staff changed the hours is never cancelled
 * sooner than the time its customer was told: it gets the longer of the old and the new value. A longer new value
 * helps waiting orders too. Orders placed after the change use the new value.
 */
export function hoursFor(hours: number, change: HoursChange | undefined, placedAt: Date | string): number {
  if (!change || !(new Date(placedAt).getTime() < new Date(change.at).getTime())) return hours
  return Math.max(hours, change.previous)
}

export const autoCancelHoursFor = (c: Pick<CashAppConfig, "autoCancelHours" | "autoCancelChange">, placedAt: Date | string) =>
  hoursFor(c.autoCancelHours, c.autoCancelChange, placedAt)
export const reportedGraceHoursFor = (c: Pick<CashAppConfig, "reportedGraceHours" | "reportedGraceChange">, placedAt: Date | string) =>
  hoursFor(c.reportedGraceHours, c.reportedGraceChange, placedAt)

