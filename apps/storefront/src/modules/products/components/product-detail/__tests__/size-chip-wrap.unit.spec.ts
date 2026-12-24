// Product size chips (page and sheet share ProductDetail) must keep a long label such as
// "Assorted pre-roll multipack (12 units)" inside the band at 320 px with 200% text: the label wraps, the chip never
// grows past the band, and rows stay equal width. Layout itself is proven by the lane's browser capture; this pins
// the CSS contract that makes it possible, so a later edit cannot reintroduce a nowrap label.
import fs from "fs"
import path from "path"

const SRC = path.resolve(__dirname, "../../../../..")
const css = fs.readFileSync(path.join(SRC, "styles/original/product.css"), "utf8")
const detail = fs.readFileSync(path.join(SRC, "modules/products/components/product-detail/index.tsx"), "utf8")

function rule(selector: string): string {
  const re = new RegExp(`(^|\\n)${selector.replace(/[.[\]"=]/g, (c) => `\\${c}`)}\\s*\\{([^}]*)\\}`)
  const m = css.match(re)
  if (!m) throw new Error(`missing rule ${selector}`)
  return m[2]
}

describe("product size chip wrapping", () => {
  it("labels wrap, never nowrap, and may break a very long word", () => {
    const label = rule(".rf-product-size-label")
    expect(label).not.toMatch(/nowrap/)
    expect(label).toMatch(/overflow-wrap:anywhere|\[overflow-wrap:anywhere\]/)
    expect(label).toMatch(/text-center/)
    expect(label).toMatch(/min-w-8/)
  })

  it("chips share a row equally and are capped at the band width", () => {
    const chip = rule(".rf-product-size")
    expect(chip).toMatch(/\bflex-1\b/)
    expect(chip).toMatch(/\bbasis-0\b/)
    // fit-content resolves to min(max-content, max(min-content, available)): with a wrapping label it never exceeds the band.
    expect(chip).toMatch(/\bmin-w-fit\b/)
    expect(chip).toMatch(/\bmax-w-full\b/)
    expect(chip).not.toMatch(/nowrap/)
  })

  it("chips keep the 44 px target and approved colours", () => {
    expect(css).toMatch(/\.rf-product-options \.rf-product-size\s*\{[^}]*min-height:\s*2\.75rem/)
    const chip = rule(".rf-product-size")
    expect(chip).toMatch(/bg-band-chip/)
    expect(chip).toMatch(/text-white/)
    expect(chip).toMatch(/font-bold/)
    expect(rule('.rf-product-size[aria-pressed="true"]')).toMatch(/bg-white text-magenta-deep/)
  })

  it("the picker markup adds no nowrap and keeps the corner bolt and band", () => {
    const picker = detail.slice(detail.indexOf('data-testid="product-options"'), detail.indexOf("</fieldset>"))
    expect(picker).not.toMatch(/nowrap/)
    expect(picker).toMatch(/bg-band/)
    expect(picker).toMatch(/<ChipBolt \/>/)
  })
})
