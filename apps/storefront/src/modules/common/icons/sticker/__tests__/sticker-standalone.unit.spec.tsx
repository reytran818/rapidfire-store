// The shared sticker must draw its own artwork: rendering it alone, with no definitions mounted anywhere else in the
// document, has to produce the filled shape (the cohesion baseline). A fragment reference such as <use href="#..."/>
// would render nothing in an email preview, a test page or any document that lacks the definitions.
import fs from "fs"
import path from "path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import Sticker, { CHIP_BOLT_SIZE, ChipBolt, type StickerShape } from "@modules/common/icons/sticker"

const SHAPES: StickerShape[] = ["bolt", "receipt", "check"]

describe("Sticker renders standalone artwork", () => {
  it.each(SHAPES)("%s draws a filled, outlined shape without external definitions", (shape) => {
    const html = renderToStaticMarkup(createElement(Sticker, { shape }))
    expect(html).not.toMatch(/<use\b/)
    expect(html).not.toMatch(/href="#/)
    expect(html).toMatch(/fill="#FFC21A"/)
    expect(html).toMatch(/stroke="#1d1d1f"/)
    expect(html).toMatch(/<(path|circle)\b/)
    expect(html).toMatch(/aria-hidden="true"/)
  })

  it("the bolt is the approved card bolt path", () => {
    const html = renderToStaticMarkup(createElement(Sticker, { shape: "bolt", size: 14 }))
    expect(html).toContain('d="M13.5 2 5 13.2h5.6L9.6 22 19 10.2h-5.7L13.5 2Z"')
    expect(html).toMatch(/width="14"/)
  })
})

describe("no layout-level sticker definitions", () => {
  it("the root layout does not mount sticker definitions", () => {
    const layout = fs.readFileSync(path.resolve(__dirname, "../../../../../app/layout.tsx"), "utf8")
    expect(layout).not.toMatch(/Sticker/)
  })
})

describe("size-chip corner bolt (owner, 2026-12-02: big and easy to see)", () => {
  it("draws the bolt at 24 px on the chip corner", () => {
    const html = renderToStaticMarkup(createElement(ChipBolt))
    expect(CHIP_BOLT_SIZE).toBe(24)
    expect(html).toMatch(/width="24"/)
    expect(html).toMatch(/rf-chip-bolt[^"]*absolute/)
  })
  it("is the one bolt every size picker uses", () => {
    for (const file of ["products/components/product-tile/index.tsx", "products/components/product-detail/index.tsx"]) {
      const source = fs.readFileSync(path.join(__dirname, "../../../../", file), "utf8")
      expect(source).toContain("<ChipBolt />")
      expect(source).not.toMatch(/<Sticker shape="bolt" \/>/)
    }
  })
})
