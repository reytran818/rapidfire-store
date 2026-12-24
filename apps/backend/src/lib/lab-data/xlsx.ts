import { SheetParseError } from "./csv"
import type { GridCell } from "./sheet"

// Reads the first worksheet of an .xlsx file into a grid. Dates come back as
// Date objects (UTC), numbers as numbers. read-excel-file is MIT licensed,
// small and actively maintained; it only reads, which is all we need.
export async function readXlsxGrid(buffer: Buffer): Promise<GridCell[][]> {
  const bytes = buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength
  ) as ArrayBuffer
  let data: unknown
  try {
    // Dynamic import: the package ships ESM and CJS builds and this project
    // is compiled as CommonJS.
    const { readSheet } = await import("read-excel-file/universal")
    data = await readSheet(bytes)
  } catch (error) {
    throw new SheetParseError(
      `The spreadsheet could not be read: ${(error as Error).message}. Save it as .xlsx or .csv and try again.`
    )
  }
  if (!Array.isArray(data) || data.length === 0) {
    throw new SheetParseError("The spreadsheet is empty.")
  }
  return (data as unknown[][]).map((row) =>
    row.map((cell) => (cell === undefined ? null : (cell as GridCell)))
  )
}
