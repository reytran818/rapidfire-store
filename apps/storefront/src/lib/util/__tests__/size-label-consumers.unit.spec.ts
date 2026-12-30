/**
 * @jest-environment jsdom
 */
import { readdirSync, readFileSync, statSync } from "fs"
import { join, relative, resolve } from "path"
import resolveConfig from "tailwindcss/resolveConfig"
import { SIZE_LABEL_CLASS } from "../size-label-class"

// Every size label in the storefront renders the metrics of the approved product-card
// chips on main: Archivo bold, 0.875rem, line height 1.4, normal width. They come from
// ONE rule (fonts.css `.rf-size-label`) so a change to the body or display tokens
// cannot move any of them.
const ROOT = resolve(__dirname, "../../../..")
const SRC = join(ROOT, "src")

const CONSUMERS = [
  "src/modules/products/components/product-tile/index.tsx", // product-card size chips
  "src/modules/products/components/product-detail/index.tsx", // product page and product sheet chips
  "src/modules/deals/components/deal-builder.tsx", // deal-builder bundle sizes
  "src/modules/products/components/rec-card/index.tsx", // recommendation-card size label
  "src/modules/bag/components/bag-modal/index.tsx", // cart sheet line size
  "src/modules/common/components/line-item-options/index.tsx", // cart page, checkout and order line size
].sort()

// Markup that renders a size label: the size formatter, or the size-picker test ids.
const SIZE_MARKERS = [
  /from "@lib\/util\/size-label"/,
  /data-testid="(tile-size|option-button|deal-variation|rec-size)"/,
]

function walk(dir: string, out: string[] = [], ext = /\.tsx?$/): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "__tests__" || name === "node_modules") continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path, out, ext)
    else if (ext.test(name) && !/\.spec\./.test(name)) out.push(path)
  }
  return out
}

// Every typography utility the RESOLVED Tailwind config defines (presets included):
// font families (sans, serif, mono, display, ui ...), weights, sizes, line heights and
// letter spacing (every leading-* and tracking-* token), plus case, style and numeric-glyph utilities and arbitrary values.
const theme = resolveConfig(jest.requireActual(join(ROOT, "tailwind.config.js"))).theme as unknown as Record<string, Record<string, unknown>>
const fontFamilyKeys = Object.keys(theme.fontFamily)
const fontWeightKeys = Object.keys(theme.fontWeight)
const fontSizeKeys = Object.keys(theme.fontSize)
const alt = (keys: string[]) => keys.map((k) => k.replace(/[-.]/g, "\\$&")).join("|")
// A class token: optional variants (`hover:`, `small:`, arbitrary `[&]:`) and `!`, then the utility.
const METRIC_UTILITY = new RegExp(
  "^(?:(?:[\\w-]+|\\[[^\\]]*\\]):)*!?(?:" +
    [
      `font-(?:${alt([...fontFamilyKeys, ...fontWeightKeys])})`,
      `font-\\[.*\\]`,
      `text-(?:${alt(fontSizeKeys)})(?:/.+)?`,
      `text-\\[(?!#|oklch|rgb|hsl|color:|var\\(--rf-(?!fs)).*\\]`,
      `leading-.+`,
      `tracking-.+`,
      `txt-.+`,
      `(?:uppercase|lowercase|capitalize|normal-case|italic|not-italic)`,
      `(?:ordinal|slashed-zero|lining-nums|oldstyle-nums|proportional-nums|tabular-nums|diagonal-fractions|stacked-fractions|normal-nums)`,
      `subpixel-antialiased|antialiased`,
      `\\[(?:font|font-[\\w-]+|line-height|letter-spacing|text-transform|font-variant[\\w-]*):.*\\]`,
    ].join("|") +
    ")$"
)
// A declaration in a custom class rule that would change the label's metrics.
const METRIC_DECLARATION = /(^|[;{\s])(font(-[\w-]+)?|line-height|letter-spacing|text-transform)\s*:/

const stylesheetText = () => walk(SRC, [], /\.css$/).map((f) => readFileSync(f, "utf8")).join("\n")

/** The whole JSX className value that contains `index`, from `className=` to its end. */
function enclosingClassName(source: string, index: number): string | null {
  const start = source.lastIndexOf("className=", index)
  if (start < 0) return null
  let i = start + "className=".length
  const open = source[i]
  let end = -1
  if (open === '"' || open === "'") end = source.indexOf(open, i + 1)
  else if (open === "{") {
    let depth = 0
    for (; i < source.length; i++) {
      if (source[i] === "{") depth++
      else if (source[i] === "}" && --depth === 0) {
        end = i
        break
      }
    }
  }
  if (end < index) return null
  return source.slice(start, end + 1)
}

/**
 * Class tokens written in a className value: string literals, template text, and the
 * literals inside template interpolations (`${on ? "font-ui" : ""}`), so a conditional
 * override on either side of the shared class is still seen.
 */
function literalsOf(code: string): string[] {
  return Array.from(code.matchAll(/"([^"]*)"|'([^']*)'|`((?:[^`$]|\$(?!\{)|\$\{[^}]*\})*)`/g), (m) =>
    m[3] !== undefined
      ? m[3].replace(/\$\{([^}]*)\}/g, (_all, inner: string) => ` ${literalsOf(inner).join(" ")} `)
      : m[1] ?? m[2] ?? ""
  )
}

function classTokens(expression: string): string[] {
  const code = expression.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ")
  return literalsOf(code).join(" ").split(/\s+/).filter(Boolean)
}

/**
 * Every metric override found in the className value of each SIZE_LABEL_CLASS use,
 * on either side of the shared class, including custom classes whose CSS sets type.
 */
function classExpressionViolations(source: string, css: string = stylesheetText()): string[] {
  const out: string[] = []
  for (const use of Array.from(source.matchAll(/SIZE_LABEL_CLASS(?! \} from)/g))) {
    const expression = enclosingClassName(source, use.index!)
    if (!expression) {
      out.push(`SIZE_LABEL_CLASS outside a className at ${use.index}`)
      continue
    }
    for (const token of classTokens(expression)) {
      if (METRIC_UTILITY.test(token)) out.push(token)
      else if (/^[a-z][\w-]*$/.test(token) && token !== SIZE_LABEL_CLASS && css.includes(`.${token}`)) {
        const rules = Array.from(css.matchAll(new RegExp(`\\.${token}(?![\\w-])[^{]*\\{([^}]*)\\}`, "g")), (m) => m[1])
        for (const body of rules) {
          const applied = Array.from(body.matchAll(/@apply([^;]*);/g)).flatMap((m) => m[1].trim().split(/\s+/))
          if (applied.some((u) => METRIC_UTILITY.test(u)) || METRIC_DECLARATION.test(body.replace(/@apply[^;]*;/g, ""))) {
            out.push(`${token} (its CSS sets type)`)
          }
        }
      }
    }
  }
  return out
}

describe("size labels share one typography rule", () => {
  it("lists every storefront file that renders a size label, and each uses SIZE_LABEL_CLASS", () => {
    const found = walk(join(SRC, "modules"))
      .filter((file) => SIZE_MARKERS.some((re) => re.test(readFileSync(file, "utf8"))))
      .map((file) => relative(ROOT, file))
      .sort()
    expect(found).toEqual(CONSUMERS)
    for (const file of CONSUMERS) {
      expect(readFileSync(join(ROOT, file), "utf8")).toMatch(/SIZE_LABEL_CLASS[,`)\s]/)
    }
  })

describe("the size-label guard catches overrides on either side of the shared class", () => {
  it.each([
    ["family after, clx", `<span className={clx(SIZE_LABEL_CLASS, "font-ui")}>x</span>`],
    ["family before, clx", `<span className={clx("font-ui", SIZE_LABEL_CLASS)}>x</span>`],
    ["family before, template", "<p className={`font-ui ${SIZE_LABEL_CLASS} mt-1`}>x</p>"],
    ["size before, template", "<p className={`text-body ${SIZE_LABEL_CLASS}`}>x</p>"],
    ["weight before, clx", `<span className={clx("font-semibold", SIZE_LABEL_CLASS)}>x</span>`],
    ["line height before", `<span className={clx("leading-tight", SIZE_LABEL_CLASS)}>x</span>`],
    ["tracking after", `<span className={clx(SIZE_LABEL_CLASS, "tracking-label")}>x</span>`],
    ["case after", `<span className={clx(SIZE_LABEL_CLASS, "uppercase")}>x</span>`],
    ["responsive size after", `<span className={clx(SIZE_LABEL_CLASS, "small:text-lg")}>x</span>`],
    ["arbitrary property before", `<span className={clx("[font-size:1rem]", SIZE_LABEL_CLASS)}>x</span>`],
    ["custom class with typography", `<span className={clx("rf-test-typed", SIZE_LABEL_CLASS)}>x</span>`],
    ["conditional family after, template interpolation", "<span className={`${SIZE_LABEL_CLASS} ${variant ? \"font-ui\" : \"\"}`}>x</span>"],
    ["conditional family before, template interpolation", "<span className={`${variant ? 'font-ui' : ''} ${SIZE_LABEL_CLASS}`}>x</span>"],
    ["arbitrary variant family after, clx", `<span className={clx(SIZE_LABEL_CLASS, "[&]:font-ui")}>x</span>`],
    ["arbitrary variant family before, clx", `<span className={clx("[&>span]:font-ui", SIZE_LABEL_CLASS)}>x</span>`],
    ["arbitrary variant size after, template", "<span className={`${SIZE_LABEL_CLASS} [&]:text-lg`}>x</span>"],
  ])("rejects %s", (_name, source) => {
    const css = ".rf-test-typed {\n  @apply block font-ui;\n}\n"
    expect(classExpressionViolations(source, css)).not.toEqual([])
  })

  it.each([
    ["colour and layout only", `<span className={clx("rf-product-size-label", SIZE_LABEL_CLASS, "flex min-h-11 bg-white text-magenta-deep")}>x</span>`],
    ["template with colour", "<p className={`${SIZE_LABEL_CLASS} mt-0.5 text-fg-muted`}>x</p>"],
  ])("accepts %s", (_name, source) => {
    expect(classExpressionViolations(source)).toEqual([])
  })

  it("covers every configured font family, ui included", () => {
    expect(fontFamilyKeys).toEqual(expect.arrayContaining(["sans", "display", "mono", "ui"]))
    for (const family of fontFamilyKeys) {
      expect(classExpressionViolations(`<i className={clx("font-${family}", SIZE_LABEL_CLASS)} />`, "")).toEqual([`font-${family}`])
    }
  })
})

  it("never pairs the size-label class with a utility that changes its metrics, before or after it", () => {
    expect(fontSizeKeys).toEqual(expect.arrayContaining(["body", "chip", "tile-meta", "note"]))
    for (const file of CONSUMERS) {
      const source = readFileSync(join(ROOT, file), "utf8")
      expect(source.match(/SIZE_LABEL_CLASS(?! \} from)/g)?.length ?? 0).toBeGreaterThan(0)
      expect({ file, violations: classExpressionViolations(source) }).toEqual({ file, violations: [] })
    }
  })

  it("keeps no copy of the size-label metrics outside fonts.css", () => {
    const leftovers = walk(SRC)
      .filter((file) => /rf-tile-size-type/.test(readFileSync(file, "utf8")))
      .map((file) => relative(ROOT, file))
    expect(leftovers).toEqual([])
    const stylesheets = walk(SRC, [], /\.css$/)
    const definitions = stylesheets.filter((f) => /\.rf-size-label\s*\{/.test(readFileSync(f, "utf8")))
    expect(definitions.map((f) => relative(ROOT, f))).toEqual(["src/styles/fonts.css"])
  })

  it("computes the approved card-chip metrics, including inside the product page chips", () => {
    const fonts = document.createElement("style")
    fonts.textContent = readFileSync(join(SRC, "styles/fonts.css"), "utf8")
    const product = document.createElement("style")
    // jsdom ignores @apply; the plain selectors are what this test needs.
    product.textContent = readFileSync(join(SRC, "styles/original/product.css"), "utf8").replace(/@apply[^;]*;/g, "")
    document.head.append(fonts, product)
    const host = document.createElement("div")
    host.innerHTML = `
      <span class="${SIZE_LABEL_CLASS}" data-k="plain">1 oz</span>
      <div class="rf-product-options"><button class="rf-product-size">
        <span class="rf-product-size-label ${SIZE_LABEL_CLASS}" data-k="product">3.5 g</span>
        <span class="rf-product-size-price" data-k="price">$20.00</span>
      </button></div>`
    document.body.append(host)
    try {
      for (const k of ["plain", "product"]) {
        const style = getComputedStyle(host.querySelector(`[data-k="${k}"]`)!)
        expect({
          k,
          family: style.fontFamily.split(",")[0],
          size: style.fontSize,
          stretch: style.fontStretch,
          weight: style.fontWeight,
          lineHeight: style.lineHeight,
        }).toEqual({ k, family: "Archivo", size: "0.875rem", stretch: "100%", weight: "700", lineHeight: "1.4" })
      }
    } finally {
      host.remove()
      fonts.remove()
      product.remove()
    }
  })
})
