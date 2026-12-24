import { gzipSync } from "node:zlib"
import { zipSync, strToU8 } from "fflate"
import { parseCsv, sniffDelimiter, toCsv, SheetParseError } from "../csv"
import { bufferToText, decodeUpload, looksLikeXlsx } from "../encoding"
import { parseSheet, TEMPLATE_COLUMNS } from "../sheet"
import { readXlsxGrid } from "../xlsx"

describe("parseCsv", () => {
  it("parses quoted cells containing commas, quotes and newlines", () => {
    const grid = parseCsv('handle,effects,lab_name\r\nblue-dream,"relaxed, happy","Lab ""One"""\r\nog,"a\nb",x\r\n')
    expect(grid).toEqual([
      ["handle", "effects", "lab_name"],
      ["blue-dream", "relaxed, happy", 'Lab "One"'],
      ["og", "a\nb", "x"],
    ])
  })

  it("strips a UTF-8 byte order mark", () => {
    const grid = parseCsv("﻿handle,sku\nblue-dream,SKU1\n")
    expect(grid[0]).toEqual(["handle", "sku"])
  })

  it("handles Windows (CRLF), Unix (LF) and old Mac (CR) line endings", () => {
    const expected = [["a", "b"], ["1", "2"]]
    expect(parseCsv("a,b\r\n1,2\r\n")).toEqual(expected)
    expect(parseCsv("a,b\n1,2\n")).toEqual(expected)
    expect(parseCsv("a,b\r1,2\r")).toEqual(expected)
  })

  it("keeps blank lines as empty rows; parseSheet skips them but keeps row numbers", () => {
    const grid = parseCsv("handle,sku,thc_percentage\na,1,20\n,,\n\n,,,\nb,2,21\n,,\n")
    expect(grid).toHaveLength(7)
    const sheet = parseSheet(grid)
    expect(sheet.rows.map((r) => [r.row, r.key.handle])).toEqual([
      [2, "a"],
      [6, "b"],
    ])
  })

  it("accepts ragged rows", () => {
    const grid = parseCsv("a,b,c\n1,2\n1,2,3,4\n")
    expect(grid).toHaveLength(3)
  })

  it("detects semicolon and tab delimiters (European Excel)", () => {
    expect(sniffDelimiter("handle;sku;thc_percentage\n")).toBe(";")
    expect(sniffDelimiter("handle\tsku\n")).toBe("\t")
    expect(sniffDelimiter('"a,b";c;d\n')).toBe(";")
    expect(parseCsv("handle;effects\nog;relaxed, happy\n")).toEqual([
      ["handle", "effects"],
      ["og", "relaxed, happy"],
    ])
  })

  it("rejects an empty file with a readable error", () => {
    expect(() => parseCsv("  \n ")).toThrow(SheetParseError)
  })

  it("rejects a broken quote with a readable error", () => {
    expect(() => parseCsv('a,b\n"unterminated,2\n')).toThrow(/could not be read/)
  })
})

describe("toCsv", () => {
  it("writes a BOM, CRLF and quotes where needed", () => {
    const text = toCsv([["a", "b"], ["x,y", 'say "hi"'], [1.5, null]])
    expect(text.startsWith("﻿")).toBe(true)
    expect(text).toContain('a,b\r\n"x,y","say ""hi"""\r\n1.5,\r\n')
  })

  it("neutralises spreadsheet formulas and round-trips through parseCsv", () => {
    const text = toCsv([["title"], ["=HYPERLINK(1)"], ["+1"], ["@cmd"], ["-x"]])
    expect(text).toContain("'=HYPERLINK(1)")
    const grid = parseSheetless(text)
    expect(grid[1][0]).toBe("'=HYPERLINK(1)")
  })
})

function parseSheetless(text: string) {
  return parseCsv(text)
}

describe("parseSheet", () => {
  it("maps headers, aliases and case differences", () => {
    const grid = parseCsv(
      "Handle,SKU,Product Title,THC %,CBD %,Test Date,COA Link,Terpene,Unknown Col\n" +
        "blue-dream,BD-1,Blue Dream,22.5,0.4,2026-03-15,https://x.example.com/a.pdf,limonene,zzz\n"
    )
    const sheet = parseSheet(grid)
    expect(sheet.lab_columns).toEqual([
      "thc_percentage",
      "cbd_percentage",
      "terpenes",
      "lab_tested_at",
      "coa_url",
    ])
    expect(sheet.ignored_columns).toEqual(["Unknown Col"])
    expect(sheet.rows[0]).toMatchObject({
      row: 2,
      key: { handle: "blue-dream", sku: "BD-1", legacy_id: "" },
      input: {
        thc_percentage: "22.5",
        cbd_percentage: "0.4",
        lab_tested_at: "2026-03-15",
        coa_url: "https://x.example.com/a.pdf",
        terpenes: "limonene",
      },
    })
    // Read-only columns are not part of the input.
    expect(sheet.rows[0].input).not.toHaveProperty("product_title")
  })

  it("leaves empty cells out of the input so they mean no change", () => {
    const sheet = parseSheet(parseCsv("handle,thc_percentage,effects\nog,,\n"))
    expect(sheet.rows[0].input).toEqual({})
  })

  it("keeps CLEAR as typed", () => {
    const sheet = parseSheet(parseCsv("handle,thc_percentage\nog,CLEAR\n"))
    expect(sheet.rows[0].input).toEqual({ thc_percentage: "CLEAR" })
  })

  it("numbers rows the way Excel does", () => {
    const sheet = parseSheet(parseCsv("handle,thc_percentage\na,1\n\nb,2\n"))
    expect(sheet.rows.map((r) => r.row)).toEqual([2, 4])
  })

  it("requires an identifying column and a lab column", () => {
    expect(() => parseSheet(parseCsv("product_title,thc_percentage\nx,1\n"))).toThrow(/identifying column/)
    expect(() => parseSheet(parseCsv("handle,product_title\nx,y\n"))).toThrow(/No lab data columns/)
  })

  it("rejects duplicate columns", () => {
    expect(() => parseSheet(parseCsv("handle,thc,THC %\nx,1,2\n"))).toThrow(/more than once/)
  })

  it("rejects header-only files", () => {
    expect(() => parseSheet(parseCsv("handle,thc_percentage\n"))).toThrow(/no data rows/)
  })

  it("strips the apostrophe guard written by the template", () => {
    const sheet = parseSheet(parseCsv("handle,lab_name\nog,'=Lab\n"))
    expect(sheet.rows[0].input.lab_name).toBe("=Lab")
  })

  it("template columns start with the keys and end with every lab field", () => {
    expect(TEMPLATE_COLUMNS.slice(0, 3)).toEqual(["handle", "legacy_id", "sku"])
    expect(TEMPLATE_COLUMNS).toContain("coa_url")
    expect(TEMPLATE_COLUMNS).toContain("thc_mg_per_unit")
  })
})

describe("decodeUpload", () => {
  it("decodes plain, base64 and gzip+base64", () => {
    const text = "handle,thc_percentage\nog,20\n"
    expect(decodeUpload(text, "plain").toString()).toBe(text)
    expect(decodeUpload(Buffer.from(text).toString("base64"), "base64").toString()).toBe(text)
    expect(decodeUpload(gzipSync(Buffer.from(text)).toString("base64"), "gzip+base64").toString()).toBe(text)
  })

  it("rejects corrupt gzip", () => {
    expect(() => decodeUpload("bm90Z3ppcA==", "gzip+base64")).toThrow(/could not be decoded/)
  })

  it("falls back to Windows-1252 for Excel 'CSV (Comma delimited)'", () => {
    expect(bufferToText(Buffer.from("café", "utf8"))).toBe("café")
    expect(bufferToText(Buffer.from([0x63, 0x61, 0x66, 0xe9]))).toBe("café")
  })

  it("recognises zip files", () => {
    expect(looksLikeXlsx(Buffer.from([0x50, 0x4b, 3, 4, 0]))).toBe(true)
    expect(looksLikeXlsx(Buffer.from("handle,sku"))).toBe(false)
  })
})

function buildXlsx(rows: string): Buffer {
  const files = {
    "[Content_Types].xml": strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'
    ),
    "_rels/.rels": strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'
    ),
    "xl/workbook.xml": strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>'
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'
    ),
    "xl/styles.xml": strToU8(
      '<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font/></fonts><fills count="1"><fill/></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>'
    ),
    "xl/worksheets/sheet1.xml": strToU8(
      `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`
    ),
  }
  return Buffer.from(zipSync(files))
}

const str = (ref: string, text: string) =>
  `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`

describe("readXlsxGrid", () => {
  it("reads strings, numbers and date cells", async () => {
    const xlsx = buildXlsx(
      `<row r="1">${str("A1", "handle")}${str("B1", "thc_percentage")}${str("C1", "lab_tested_at")}</row>` +
        `<row r="2">${str("A2", "blue-dream")}<c r="B2"><v>22.5</v></c><c r="C2" s="1"><v>46096</v></c></row>`
    )
    expect(looksLikeXlsx(xlsx)).toBe(true)
    const grid = await readXlsxGrid(xlsx)
    expect(grid[0]).toEqual(["handle", "thc_percentage", "lab_tested_at"])
    expect(grid[1][0]).toBe("blue-dream")
    expect(grid[1][1]).toBe(22.5)
    expect(grid[1][2]).toBeInstanceOf(Date)

    const sheet = parseSheet(grid)
    expect(sheet.rows[0].input.thc_percentage).toBe(22.5)
    // 46096 is 2026-03-15 in the Excel 1900 date system.
    expect(sheet.rows[0].input.lab_tested_at).toBe("2026-03-15")
  })

  it("rejects files that are not spreadsheets", async () => {
    await expect(readXlsxGrid(Buffer.from("not a zip"))).rejects.toThrow(/could not be read/)
  })
})
