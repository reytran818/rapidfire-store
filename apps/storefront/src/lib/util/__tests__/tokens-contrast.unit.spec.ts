// Contrast of the original-layout card colours (globals.css), light and dark. WCAG 2.2 AA: 4.5:1 for text.
import fs from "fs"
import path from "path"
import postcss from "postcss"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import ToastRegion from "@modules/common/components/toast-region"

const mockToasts = ["info", "success", "error"].map((tone, id) => ({ id, tone, message: "Removed", action: { label: "Undo", onClick() {} } }))
jest.mock("@lib/context/toast-context", () => ({ useToastState: () => ({ toasts: mockToasts }) }))

const css = fs.readFileSync(path.resolve(__dirname, "../../../styles/globals.css"), "utf8")

const block = (start: string) => {
  const from = css.indexOf(start)
  return css.slice(from, css.indexOf("\n}", from))
}
const light = block(":root {\n  color-scheme: light;")
const dark = block(':root[data-theme="dark"] {')

const token = (scope: string, name: string): [number, number, number] => {
  const match = scope.match(new RegExp(`--rf-${name}:\\s*([\\d.]+)\\s+([\\d.]+)\\s+([\\d.]+)`))
  if (!match) throw new Error(`token ${name} not found`)
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

// oklch -> linear sRGB -> relative luminance
function luminance([l, c, h]: [number, number, number]) {
  const a = c * Math.cos((h * Math.PI) / 180)
  const b = c * Math.sin((h * Math.PI) / 180)
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3
  const r = 4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_
  const g = -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_
  const bl = -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_
  const clamp = (x: number) => Math.min(1, Math.max(0, x))
  return 0.2126 * clamp(r) + 0.7152 * clamp(g) + 0.0722 * clamp(bl)
}
const ratio = (a: [number, number, number], b: [number, number, number]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}
const WHITE: [number, number, number] = [1, 0, 0]

describe("original-layout card colours meet 4.5:1", () => {
  test("light: magenta digits on the pale card and on the page", () => {
    expect(ratio(token(light, "price-pink"), token(light, "card"))).toBeGreaterThanOrEqual(4.5)
    expect(ratio(token(light, "price-pink"), token(light, "canvas"))).toBeGreaterThanOrEqual(4.5)
  })
  test("light: body and muted text on the pale card", () => {
    expect(ratio(token(light, "fg"), token(light, "card"))).toBeGreaterThanOrEqual(4.5)
    expect(ratio(token(light, "fg-muted"), token(light, "card"))).toBeGreaterThanOrEqual(4.5)
  })
  test("magenta text on the white selected size chip, and white text on an unselected chip and the add bar", () => {
    expect(ratio(token(light, "magenta-deep"), WHITE)).toBeGreaterThanOrEqual(4.5)
    expect(ratio(WHITE, token(light, "band-chip"))).toBeGreaterThanOrEqual(4.5)
    expect(ratio(WHITE, token(dark, "band-chip"))).toBeGreaterThanOrEqual(4.5)
    expect(ratio(WHITE, token(light, "action"))).toBeGreaterThanOrEqual(4.5)
  })
  test("dark: magenta digits on the dark card and on the page, and body text on the card", () => {
    expect(ratio(token(dark, "price-pink"), token(dark, "card"))).toBeGreaterThanOrEqual(4.5)
    expect(ratio(token(dark, "price-pink"), token(dark, "canvas"))).toBeGreaterThanOrEqual(4.5)
    expect(ratio(token(dark, "fg"), token(dark, "card"))).toBeGreaterThanOrEqual(4.5)
  })
  test("dark: muted text on the dark card (the token is the light ink at its own alpha, blended on the card)", () => {
    // fg-muted in dark mode is fg at 0.72 alpha: blend lightness-wise on the card as an upper bound check.
    const fg = token(dark, "fg")
    const card = token(dark, "card")
    const alpha = Number(dark.match(/--rf-fg-muted-a:\s*([\d.]+)/)![1])
    const blended: [number, number, number] = [fg[0] * alpha + card[0] * (1 - alpha), 0, 0]
    expect(ratio(blended, card)).toBeGreaterThanOrEqual(4.5)
  })
  test("the selected chip stands out from its band (3:1) and an unselected chip is a visible tone step (1.5:1)", () => {
    expect(ratio(WHITE, token(light, "band"))).toBeGreaterThanOrEqual(3)
    expect(ratio(token(light, "band-chip"), token(light, "band"))).toBeGreaterThanOrEqual(1.5)
  })
})


test("the shared pink mark meets 3:1 against light canvas and the footer band", () => {
  expect(ratio(token(light, "brand"), token(light, "canvas"))).toBeGreaterThanOrEqual(3)
  expect(ratio(token(light, "brand"), token(light, "band"))).toBeGreaterThanOrEqual(3)
  expect(ratio(WHITE, token(light, "brand"))).toBeGreaterThanOrEqual(3)
})

describe("original hero and gate contrast", () => {
  test("white gate copy stays readable over the brightest possible artwork under the tint", () => {
    const alpha = Number(light.match(/--rf-gate-tint-a:\s*([\d.]+)/)?.[1])
    expect(Number.isFinite(alpha)).toBe(true)
    // Composite black over white in sRGB, then linearise for WCAG luminance.
    const channel = 1 - alpha
    const linear = channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    expect(1.05 / (linear + 0.05)).toBeGreaterThanOrEqual(4.5)
  })

  test("the hero Shop now is the pink primary button with legible white text on every slide (owner decision: pink Shop now everywhere)", () => {
    const fg = (scope: string) => (scope.includes("--rf-action-fg:") ? token(scope, "action-fg") : token(light, "action-fg"))
    expect(ratio(fg(light), token(light, "action"))).toBeGreaterThanOrEqual(4.5)
    expect(ratio(fg(dark), token(dark, "action"))).toBeGreaterThanOrEqual(4.5)
    const source = fs.readFileSync(path.resolve(__dirname, "../../../modules/home/components/home-hero.tsx"), "utf8")
    expect(source).toMatch(/<ActionButton[^>]*variant="primary"/)
    expect(source).not.toContain("bg-white")
  })

  test("dark colors require an explicit opt-in, including for the social buttons", () => {
    expect(css).not.toContain("prefers-color-scheme")
    expect(dark).toContain("color-scheme: dark")
    expect(css).toMatch(/:root\[data-theme="dark"\] \.rf-social--google/)
  })
})


describe("visible server-action failures meet AA in both themes", () => {
  test.each([["light", light], ["dark", dark]])("%s danger ink on every error surface", (_theme, scope) => {
    for (const surface of ["canvas", "panel", "panel-raised"]) {
      expect(ratio(token(scope, "danger"), token(scope, surface))).toBeGreaterThanOrEqual(4.5)
    }
  })
})

describe("every word of a message can be read in both themes", () => {
  // "Undo" kept the page's own colour from the time when messages were dark: white on white.
  const html = renderToStaticMarkup(createElement(ToastRegion))
  const colours = (utility: string) => Array.from(new Set(Array.from(html.matchAll(new RegExp(`[ "]${utility}-([\\w-]+)`, "g")), (match) => match[1])))
    .filter((name) => light.includes(`--rf-${name}:`))
  test.each([["light", light], ["dark", dark]])("%s", (_theme, scope) => {
    expect(html.match(/Undo/g)).toHaveLength(3)
    expect(colours("bg")).toEqual(["panel-raised"])
    expect(colours("text")).toEqual(expect.arrayContaining(["fg", "danger"]))
    for (const colour of colours("text")) expect(ratio(token(scope, colour), token(scope, "panel-raised"))).toBeGreaterThanOrEqual(4.5)
  })
})

describe("shared surface contrast in both themes", () => {
  const stylesheet = postcss.parse(css)
  test.each([
    ["light", ":root"],
    ["explicit dark", ':root[data-theme="dark"]'],
  ])("%s panel, layer, field and band colours", (_theme, selector) => {
    const themeToken = (name: string) => {
      let declaration = ""
      stylesheet.walkRules(selector, (rule) => {
        rule.walkDecls(`--rf-${name}`, ({ value }) => {
          declaration = `--rf-${name}: ${value};`
        })
      })
      return token(declaration || light, name)
    }
    const fg = themeToken("fg")
    const outline = themeToken("hairline-strong")
    for (const role of ["canvas", "panel", "panel-raised", "panel-sunken"]) {
      const surface = themeToken(role)
      expect(ratio(fg, surface)).toBeGreaterThanOrEqual(4.5)
      expect(ratio(outline, surface)).toBeGreaterThanOrEqual(3)
    }
    expect(ratio(WHITE, themeToken("band"))).toBeGreaterThanOrEqual(4.5)
    expect(ratio(WHITE, themeToken("action"))).toBeGreaterThanOrEqual(4.5)
  })
})
