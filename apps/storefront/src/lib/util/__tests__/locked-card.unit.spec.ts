import fs from "fs"
import path from "path"

// The original product card is owner-locked (DECISIONS.md, the pale-body card contract). The shared
// surfaces work must never restyle it: these are main's exact card classes and photo-well values.

const root = path.resolve(__dirname, "../../..")
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8")

const CARD =
  "rf-catalog-card relative flex h-full w-full flex-col overflow-hidden rounded-tile bg-card text-fg"
const WELL = "relative aspect-square overflow-hidden bg-card-well"
const SOLD_OUT =
  "flex min-h-11 w-full items-center justify-center bg-band-chip font-display text-body font-bold text-white"
const STEPPER = "rf-card-bar min-h-11 !rounded-none"

const cards = {
  "modules/products/components/product-tile/index.tsx": { card: 1, well: 1, soldOut: 1, stepper: 1, request: 1 },
  "modules/products/components/rec-card/index.tsx": { card: 1, well: 1, soldOut: 1, stepper: 1, request: 0 },
}

const count = (text: string, needle: string) => text.split(needle).length - 1

describe("locked original product card", () => {
  it.each(Object.entries(cards))("%s keeps the approved card classes", (file, expected) => {
    const source = read(file)
    expect(count(source, `"${CARD}"`)).toBe(expected.card)
    expect(count(source, `"${WELL}"`)).toBe(expected.well)
    expect(count(source, `"${SOLD_OUT}"`)).toBe(expected.soldOut)
    expect(count(source, `"${STEPPER}"`)).toBe(expected.stepper)
    expect(count(source, '<div className="bg-card p-2">')).toBe(expected.request)
    // The card has no outer border and never sits on a generic panel surface.
    expect(source).not.toMatch(/rf-catalog-card[^"]*\b(?:border|bg-panel)/)
    expect(source).not.toMatch(/rf-card-bar[^"]*rounded-(?!none)/)
  })

  it("keeps the original tile utility classes verbatim", () => {
    const tile = read("modules/products/components/product-tile/index.tsx")
    for (const classes of [
      "flex h-full items-center justify-center font-display text-micro uppercase tracking-widest text-fg-muted",
      "absolute left-2 top-2 flex flex-wrap gap-1",
      "rf-catalog-card-body flex flex-1 flex-col gap-1 p-2",
      "pt-1 font-display text-tile-meta font-medium uppercase tracking-[0.14em] text-fg-muted [overflow-wrap:break-word]",
      "flex items-start justify-between gap-x-2",
    ]) expect(tile).toContain(`className="${classes}"`)
  })

  it("keeps the card body and photo well colours in both themes", () => {
    const css = read("styles/globals.css")
    const light = css.slice(0, css.indexOf(':root[data-theme="dark"]'))
    const dark = css.slice(css.indexOf(':root[data-theme="dark"]'))
    expect(light).toMatch(/--rf-card: 0\.955 0\.004 270;/)
    expect(light).toMatch(/--rf-card-well: 0\.9674 0\.0013 286\.4;/)
    expect(dark).toMatch(/--rf-card: 0\.2 0\.02 270;/)
    expect(dark).toMatch(/--rf-card-well: 0\.19 0\.02 270;/)
  })
})
