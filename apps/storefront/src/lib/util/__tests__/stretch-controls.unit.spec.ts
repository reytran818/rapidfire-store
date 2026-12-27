// Controls inside a bar whose height comes from a min-height must fill it with self-stretch: a
// percentage height (h-full) cannot resolve against a min-height-only parent, so the control
// collapses to its icon at the top of the bar (CEO screenshot 2026-10-19, stepper buttons).
import fs from "fs"
import path from "path"

const SRC = path.resolve(__dirname, "../../..")
const read = (file: string) => fs.readFileSync(path.join(SRC, file), "utf8")

const CASES: Array<{ file: string; marker: string }> = [
  { file: "modules/design/components/stepper.tsx", marker: "const btn = clx(" },
  { file: "modules/layout/components/side-menu/panel.tsx", marker: 'aria-label="Close menu"' },
  { file: "modules/layout/components/search/panel.tsx", marker: 'aria-label="Close search"' },
  { file: "modules/layout/components/search/panel.tsx", marker: 'aria-label="Name or brand. Search products, brands and categories"' },
]

describe("controls in min-height bars stretch instead of using h-full", () => {
  it.each(CASES)("$file ($marker)", ({ file, marker }) => {
    const source = read(file)
    const at = source.indexOf(marker)
    expect(at).toBeGreaterThan(-1)
    // the className of this control is within the next few lines of its marker
    const element = source.slice(at, at + 600)
    const className = /className=(?:\{?\s*)?"([^"]+)"/.exec(element)?.[1] ?? /"(flex[^"]*)"/.exec(element)?.[1] ?? ""
    expect(className).toContain("self-stretch")
    expect(className.split(/\s+/)).not.toContain("h-full")
  })
})
