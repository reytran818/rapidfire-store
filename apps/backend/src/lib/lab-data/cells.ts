// Turns a raw cell (CSV text, spreadsheet value or JSON) into an intent:
// leave the field alone, erase it, or set a value.

export const CLEAR_KEYWORD = "CLEAR"

export type CellIntent =
  | { kind: "skip" }
  | { kind: "clear" }
  | { kind: "value"; value: unknown }

export function isClearKeyword(value: string): boolean {
  return value.trim().toUpperCase() === CLEAR_KEYWORD
}

export function interpretCell(raw: unknown): CellIntent {
  if (raw === undefined) {
    return { kind: "skip" }
  }
  // Explicit JSON null = erase. (CSV cells are never null.)
  if (raw === null) {
    return { kind: "clear" }
  }
  if (typeof raw === "string") {
    const text = raw.trim()
    if (text === "") {
      return { kind: "skip" }
    }
    if (isClearKeyword(text)) {
      return { kind: "clear" }
    }
    return { kind: "value", value: text }
  }
  if (Array.isArray(raw)) {
    return raw.length === 0 ? { kind: "clear" } : { kind: "value", value: raw }
  }
  if (typeof raw === "number" && Number.isNaN(raw)) {
    return { kind: "skip" }
  }
  return { kind: "value", value: raw }
}

export type NumberResult =
  | { ok: true; value: number }
  | { ok: false; message: string }

const NOT_DETECTED = /^(nd|n\/d|n\.d\.|nr|bql|bloq|<\s*loq|<\s*lod|<\s*[\d.]+)$/i

export function parseNumber(raw: unknown): NumberResult {
  if (typeof raw === "number") {
    return Number.isFinite(raw)
      ? { ok: true, value: raw }
      : { ok: false, message: "Enter a number." }
  }
  if (typeof raw !== "string") {
    return { ok: false, message: "Enter a number." }
  }
  const text = raw.trim()
  if (NOT_DETECTED.test(text)) {
    return {
      ok: false,
      message: `"${text}" is not a number. Enter 0 only if the lab report says none was detected, otherwise leave the cell empty.`,
    }
  }
  const stripped = text.replace(/\s*(%|mg|mg\/g|mg\/unit)$/i, "").trim()
  if (/^-?\d+,\d+$/.test(stripped)) {
    return {
      ok: false,
      message: `"${text}" uses a comma as the decimal mark. Use a dot, for example 22.5.`,
    }
  }
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(stripped)) {
    return { ok: false, message: `"${text}" is not a number.` }
  }
  const value = Number(stripped)
  if (!Number.isFinite(value)) {
    return { ok: false, message: `"${text}" is not a number.` }
  }
  return { ok: true, value }
}

export function hasAtMostTwoDecimals(value: number): boolean {
  return Math.abs(Math.round(value * 100) / 100 - value) < 1e-9
}
