// CSV for the admin exports. Cells go through the same formula guard as the
// buying-list CSV: a leading = + - @, space, tab, CR, LF or a full-width form
// gets an apostrophe, so a name or note typed by an applicant cannot run as a
// formula in Excel or Sheets. Plain negative numbers are left alone.
import { csvCell } from "../../../lib/forecasting/csv"

export { csvCell }

export function csvRow(cells: unknown[]): string {
  return cells.map(csvCell).join(",")
}

export function toCsv(header: string[], rows: unknown[][]): string {
  return [csvRow(header), ...rows.map(csvRow)].join("\r\n") + "\r\n"
}
