import { csvCell, toCsv } from "../lib/csv"

describe("affiliate CSV", () => {
  it("neutralises spreadsheet formulas in typed text", () => {
    for (const evil of ["=HYPERLINK(\"http://x\")", "+1+1", "-2+3", "@SUM(A1)", " =1", "\t=1", "\n=1", "\r=1", "＝1", "＋1", "－1", "＠x"]) {
      expect(csvCell(evil).startsWith(`"'`)).toBe(true)
    }
  })
  it("leaves plain negative numbers and normal text alone", () => {
    expect(csvCell("-3.50")).toBe('"-3.50"')
    expect(csvCell(-3.5)).toBe('"-3.5"')
    expect(csvCell("Jane Doe")).toBe('"Jane Doe"')
    expect(csvCell(null)).toBe('""')
  })
  it("escapes quotes", () => {
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
  })
  it("guards every cell of a row, header included", () => {
    const csv = toCsv(["Name", "=bad"], [["=cmd|' /C calc'!A0", "ok"]])
    expect(csv).toBe(`"Name","'=bad"\r\n"'=cmd|' /C calc'!A0","ok"\r\n`)
  })
})
