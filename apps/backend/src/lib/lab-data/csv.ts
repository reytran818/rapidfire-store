import { parse } from "csv-parse/sync"

export class SheetParseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "SheetParseError"
  }
}

const DELIMITERS = [",", ";", "\t"] as const

// Excel in many European locales saves "CSV" with semicolons, and "Text
// (tab delimited)" with tabs. Pick the delimiter that appears most in the
// first non-empty line, outside quotes.
export function sniffDelimiter(text: string): string {
  const firstLine = (() => {
    let inQuotes = false
    let start = 0
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      if (ch === '"') {
        inQuotes = !inQuotes
      } else if (!inQuotes && (ch === "\n" || ch === "\r")) {
        if (i > start) {
          return text.slice(start, i)
        }
        start = i + 1
      }
    }
    return text.slice(start)
  })()
  const counts = new Map<string, number>()
  let inQuotes = false
  for (const ch of firstLine) {
    if (ch === '"') {
      inQuotes = !inQuotes
    } else if (!inQuotes && (DELIMITERS as readonly string[]).includes(ch)) {
      counts.set(ch, (counts.get(ch) ?? 0) + 1)
    }
  }
  let best = ","
  let bestCount = 0
  for (const delimiter of DELIMITERS) {
    const count = counts.get(delimiter) ?? 0
    if (count > bestCount) {
      best = delimiter
      bestCount = count
    }
  }
  return best
}

// Parses CSV text into a grid of strings. Handles a UTF-8 byte order mark,
// CRLF / LF / CR line endings, quoted cells with commas, quotes and newlines,
// and ragged rows. Blank lines are kept (as rows of empty cells) so the row
// numbers reported to staff match their spreadsheet.
export function parseCsv(input: string): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input
  if (!text.trim()) {
    throw new SheetParseError("The file is empty.")
  }
  try {
    return parse(text, {
      delimiter: sniffDelimiter(text),
      bom: true,
      relax_column_count: true,
      relax_quotes: true,
      // Blank lines are kept so row numbers match what Excel shows; the sheet
      // reader skips them.
      skip_empty_lines: false,
      trim: false,
    }) as string[][]
  } catch (error) {
    throw new SheetParseError(
      `The CSV could not be read: ${(error as Error).message}`
    )
  }
}

/**
 * A cell this code formats itself and that must reach the file exactly as written: a signed amount such as
 * "-40.00", which the formula guard would otherwise turn into text that spreadsheets cannot sum. Never wrap
 * text that comes from a person or from the database.
 */
export class RawCell {
  constructor(readonly text: string) {}
}

export type CsvCell = string | number | null | undefined

// Cells that start with these are treated as formulas by spreadsheet apps.
const FORMULA_START = /^[=+@\t\r-]/

export function guardFormula(value: string): string {
  return FORMULA_START.test(value) ? `'${value}` : value
}

export function unguardFormula(value: string): string {
  return /^'[=+@\t\r-]/.test(value) ? value.slice(1) : value
}

function escapeCell(cell: CsvCell | RawCell): string {
  if (cell === null || cell === undefined) {
    return ""
  }
  if (cell instanceof RawCell) {
    return cell.text
  }
  const text = typeof cell === "number" ? String(cell) : guardFormula(cell)
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

// Excel needs the BOM to read UTF-8 correctly.
export function toCsv(rows: Array<Array<CsvCell | RawCell>>, options: { bom?: boolean } = {}): string {
  const body = rows.map((row) => row.map(escapeCell).join(",")).join("\r\n")
  return `${options.bom === false ? "" : "﻿"}${body}\r\n`
}
