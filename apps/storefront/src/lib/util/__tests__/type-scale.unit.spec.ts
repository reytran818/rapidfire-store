// Type and bar sizes follow the shopper's own text size (WCAG 2.2 1.4.4, resize text).
// Text is in rem, bars grow with their text (min-height), and nothing below 12 px is used for text.
import fs from "fs"
import path from "path"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import HeroPicture from "@modules/home/components/hero-picture"

const STOREFRONT = path.resolve(__dirname, "../../../..")
const SRC = path.join(STOREFRONT, "src")

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : walk(full)
    return /\.(tsx?|jsx?|css)$/.test(entry.name) ? [full] : []
  })
}

const files = walk(SRC)
const read = (file: string) => fs.readFileSync(file, "utf8")
const rel = (file: string) => path.relative(STOREFRONT, file)

function hits(pattern: RegExp, selected: string[]): string[] {
  return selected.flatMap((file) =>
    read(file)
      .split("\n")
      .filter((line) => pattern.test(line))
      .map((line) => `${rel(file)}: ${line.trim()}`)
  )
}

const components = files.filter((file) => !file.endsWith(".css"))
const stylesheet = files.filter((file) => file.endsWith(".css"))
const css = read(path.join(SRC, "styles/globals.css"))

const BARS = [
  "header",
  "minimum-bar",
  "pdp-add",
  "bottom-bar",
  "tabbar",
  "banner",
  "btn-sm",
  "btn-md",
  "btn-lg",
  "price-btn",
  "stepper",
]

describe("text sizes are relative", () => {
  test("no arbitrary px font size in components", () => {
    expect(hits(/text-\[\d+(\.\d+)?px\]/, components)).toEqual([])
  })

  test("no px font size in the stylesheet, tokens or @apply", () => {
    const pxFontLines = stylesheet.map(read).join("\n")
      .split("\n")
      .filter((line) => /--rf-fs-[\w-]+:\s*[\d.]+px|text-\[\d+(\.\d+)?px\]|font-size:\s*[\d.]+px/.test(line))
    expect(pxFontLines).toEqual([])
  })

  test("every font token is rem and at least 0.75rem (12 px)", () => {
    const tokens = Array.from(stylesheet.map(read).join("\n").matchAll(/--rf-fs-([\w-]+):\s*([\d.]+)rem/g))
    expect(tokens.length).toBeGreaterThanOrEqual(10)
    const tooSmall = tokens.filter((match) => Number(match[2]) < 0.75).map((match) => match[1])
    expect(tooSmall).toEqual([])
  })
})

describe("bars grow with their text", () => {
  test("no fixed-height utility on a bar; use min-h instead", () => {
    const fixed = new RegExp(`(?<![\\w-])h-(${BARS.join("|")})(?![\\w-])`)
    expect(hits(fixed, components)).toEqual([])
  })

  test("bar height tokens are declared in rem", () => {
    const declared = Array.from(css.matchAll(/--rf-(header|tabbar|minimum-bar|banner|bottom-bar|pdp-add|btn-h-sm|btn-h-md|btn-h-lg|price-btn-h|stepper-h)(?:-h)?:\s*([\d.]+)(px|rem)/g))
    expect(declared.length).toBeGreaterThan(0)
    const inPx = declared.filter((match) => match[3] === "px").map((match) => match[0])
    expect(inPx).toEqual([])
  })

  test("tailwind maps bar tokens to min-height", () => {
    const config = read(path.join(STOREFRONT, "tailwind.config.js"))
    const heightBlock = config.slice(config.indexOf("height: {"), config.indexOf("size: {"))
    expect(heightBlock).not.toMatch(/header:|tabbar:|btn-md:/)
    expect(config).toMatch(/minHeight: \{[\s\S]*header: "var\(--rf-header-h\)"/)
  })
})

describe("fixed heights (class guard)", () => {
  // A fixed height is allowed only where no text can grow: dividers and hidden boxes (h-px, h-0),
  // images (a width of auto), square icons and dots (the same w-N as h-N), inline SVG and <Image>,
  // placeholder shapes (the skeletons folder and skeleton or animate-pulse classes, which hold no text),
  // and the decorative boxes below. Every other h-N, h-[Npx] or h-[Nrem] on a component is a box that
  // may hold text and must use min-h-N, so it grows with the shopper's text size.
  const DECORATIVE = [
    "brands/[slug]/page.tsx", // aria-hidden banner block
    "tab-bar/index.tsx", // 3px indicator bar, no text
    "layout/components/search/index.tsx", // panel height, not a text box
    "skeleton-listing/index.tsx", // skeleton, no text
    "radio/index.tsx", // 14px dot, no text
  ]
  const FIXED = /(?<![\w-])h-(\d+(?:\.5)?|px|\[[\d.]+(?:px|rem)\])(?![\w-])/g

  function unexempt(file: string, line: string): string[] {
    if (DECORATIVE.some((ok) => file.endsWith(ok))) return []
    if (file.includes("/modules/skeletons/") || /\b(skeleton|animate-pulse)\b/.test(line)) return []
    // Table cells: a height on a cell is already its minimum, and min-height is ignored on cells.
    if (/\balign-middle\b/.test(line)) return []
    const exempt = (token: string) => {
      if (token === "px" || token === "0") return true
      if (/\bw-auto\b/.test(line) || /<(Image|img|svg)\b/.test(line)) return true
      const width = token.replace(".", "\\.")
      return new RegExp(`(?<![\\w-])w-${width}(?![\\w-])`).test(line)
    }
    return Array.from(line.matchAll(FIXED))
      .filter((match) => !exempt(match[1]))
      .map((match) => match[0])
  }

  test("no fixed h-N, h-[Npx] or h-[Nrem] on a text box; use min-h", () => {
    const found = components.flatMap((file) =>
      read(file)
        .split("\n")
        .filter((line) => unexempt(file, line).length > 0)
        .map((line) => `${rel(file)}: ${line.trim()}`)
    )
    expect(found).toEqual([])
  })

  test("no px line-height in the stylesheet or components", () => {
    expect(hits(/line-height:\s*[\d.]+px|(?<![\w-])leading-\[[\d.]+px\]/, [...stylesheet, ...components])).toEqual([])
  })

  test("header spacer uses rem for the second header row, not a bare px", () => {
    expect(css).not.toMatch(/--rf-header-row-h\) \+ \d+px/)
  })
})

describe("measured heights (no feedback into the bars)", () => {
  // A component writes a height only through useMeasuredHeight / MeasuredBlock (or setProperty) under a
  // `-measured` name, and never reads that name in the same file. The bars' minimum heights are rem tokens
  // that never reference a measured name, so a bar cannot lock in its own first measurement.
  const writes = components.flatMap((file) => {
    const source = read(file)
    return Array.from(source.matchAll(/(?:useMeasuredHeight(?:<[^>]*>)?\(|setProperty\(|\bname=)\s*"(--rf-[\w-]+)"/g)).map((match) => ({
      file,
      name: match[1],
      source,
    }))
  })

  test("components publish only -measured properties", () => {
    expect(writes.length).toBeGreaterThanOrEqual(3)
    const notMeasured = writes.filter((w) => !w.name.endsWith("-measured")).map((w) => `${rel(w.file)} ${w.name}`)
    expect(notMeasured).toEqual([])
  })

  test("a component never reads the property it writes", () => {
    const selfRead = writes.filter((w) => w.source.includes(`var(${w.name}`)).map((w) => `${rel(w.file)} ${w.name}`)
    expect(selfRead).toEqual([])
  })

  test("no tailwind token or bar minimum reads a property a component writes", () => {
    const config = read(path.join(STOREFRONT, "tailwind.config.js"))
    expect(config).not.toMatch(/-measured/)
    const fed = Array.from(new Set(writes.map((w) => w.name))).filter((name) => config.includes(`var(${name}`))
    expect(fed).toEqual([])
  })

  test("every -measured read in CSS has a rem fallback", () => {
    const bare = Array.from(files.map(read).join("\n").matchAll(/var\((--rf-[\w-]+-measured)\s*\)/g)).map((m) => m[1])
    expect(bare).toEqual([])
  })

  test("tab bar publishes its measured height under its own name", () => {
    const bar = read(path.join(SRC, "modules/layout/components/tab-bar/index.tsx"))
    expect(bar).toMatch(/useMeasuredHeight(?:<[^>]*>)?\("--rf-tabbar-measured"\)/)
    expect(bar).not.toMatch(/--rf-tabbar-h"/)
    expect(bar).not.toMatch(/(?<![\w-])h-4(?![\w-])/)
    expect(css).toMatch(/--rf-bottom-offset: calc\(var\(--rf-tabbar-measured, var\(--rf-tabbar-h\)\)/)
  })

  test("bottom lift follows the measured mini-cart, not a px constant", () => {
    const cart = read(path.join(SRC, "modules/bag/components/mobile-checkout-bar/index.tsx"))
    expect(cart).toMatch(/useMeasuredHeight(?:<[^>]*>)?\("--rf-mini-cart-measured"\)/)
    expect(css).toMatch(/--rf-bottom-lift:\s*calc\(var\(--rf-mini-cart-measured,/)
    expect(css).not.toMatch(/--rf-bottom-bar-h\) \+ 16px/)
  })

  test("header spacer follows the measured sticky header, not a content-independent constant", () => {
    const nav = read(path.join(SRC, "modules/layout/templates/nav/index.tsx"))
    expect(nav).toMatch(/<MeasuredBlock\s+name="--rf-header-measured"/)
    expect(css).toMatch(/\.rf-header-space \{[^}]*var\(--rf-header-measured,/)
    expect(css).not.toMatch(/body:has\(\[data-testid="minimum-bar"\]\) \.rf-header-space/)
  })
})

describe("tap targets", () => {
  test("remove-bundle button is at least 44 px tall", () => {
    const file = path.join(SRC, "modules/deals/components/remove-bundle-button.tsx")
    const source = read(file)
    expect(source).not.toMatch(/(?<![\w-])h-8(?![\w-])/)
    expect(source).toMatch(/min-h-11(?![\w-])/)
  })
})

// Keep the stylesheet list used above honest: each stylesheet file is read, so an unreadable path fails here.
test("stylesheet is in the scanned tree", () => {
  expect(stylesheet).toEqual(expect.arrayContaining(walk(path.join(SRC, "styles"))))
})

describe("mobile typography", () => {
  test("running text and small-print sentences have their own tokens", () => {
    const token = (name: string) => Number(css.match(new RegExp(`--rf-fs-${name}:\\s*([\\d.]+)rem`))?.[1])
    expect(token("prose")).toBeGreaterThanOrEqual(1)
    expect(token("note")).toBeGreaterThanOrEqual(0.875)
    expect(token("banner")).toBeGreaterThanOrEqual(0.875)
  })

  test("every form control is 16px on a narrow screen whatever the pointer, without blocking pinch zoom", () => {
    const narrow = css.match(/@media \(max-width: 767\.98px\) \{\s*input:not\(\[type="checkbox"\]\)[^}]*font-size: max\(1rem, 1em\) !important/)
    expect(narrow).not.toBeNull()
    const layout = read(path.join(SRC, "app/layout.tsx"))
    expect(layout).not.toMatch(/maximum-scale|user-scalable/)
  })

  test("reading text uses the prose size, not the 12 px label size", () => {
    for (const file of ["modules/content/blocks.tsx", "modules/reviews/reviews-section.tsx", "modules/reviews/testimonials.tsx"]) {
      expect(read(path.join(SRC, file))).toContain("text-prose")
    }
    const sentences = ["modules/reviews/reviews-section.tsx", "modules/reviews/report-button.tsx", "modules/pwa/install-card.tsx", "modules/tracking/consent-notice.tsx"]
    for (const file of sentences) expect(read(path.join(SRC, file))).not.toMatch(/text-micro/)
  })
})

describe("sentences are not set at the 12 px label size", () => {
  test("the small helper classes use the note token, not the micro one", () => {
    for (const name of ["text-xsmall-regular", "text-small-regular", "text-small-semi"]) {
      const block = css.match(new RegExp(`\\.${name}\\s*\\{([^}]*)\\}`))
      expect(block?.[1]).toMatch(/text-note/)
      expect(block?.[1]).not.toMatch(/text-micro|text-xs\b/)
    }
  })

  test("no element sets a sentence in text-micro or text-xs", () => {
    const offenders: string[] = []
    for (const file of components.filter((f) => f.endsWith(".tsx"))) {
      const source = read(file)
      const open = /<(\w+)\b[^<>]*?className=(?:"[^"]*"|\{[^<>]*?\})[^<>]*?>/g
      let match: RegExpExecArray | null
      while ((match = open.exec(source))) {
        if (!/\b(text-micro|text-xs)\b/.test(match[0])) continue
        // the element's own text up to its next tag, plus quoted strings inside braces
        const rest = source.slice(match.index + match[0].length).split("<")[0]
        const plain = rest.replace(/\{[^{}]*\}/g, " ")
        const quoted = rest.match(/"[^"\n]*"|`[^`\n]*`/g) ?? []
        // one run of text counts (a pill with a ternary of short labels is not a sentence)
        for (const run of [plain, ...quoted]) {
          const words = run.match(/[A-Za-z']+/g) ?? []
          if (words.length >= 6) offenders.push(`${rel(file)}: ${words.slice(0, 8).join(" ")}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })
})

describe("no 12 px token holds a sentence", () => {
  const SMALL = /\b(text-micro|text-xs|text-chip|text-tile-meta|text-tile-brand)\b/
  const tokenSize = (name: string) => Number(css.match(new RegExp(`--rf-fs-${name}:\\s*([\\d.]+)rem`))?.[1])

  test("hero subtitles are at least 14 px in the base token", () => {
    expect(tokenSize("hero-sub")).toBeGreaterThanOrEqual(0.875)
  })

  test("an element with a 12 px token is not clamped, relaxed or fed a sentence variable", () => {
    const offenders: string[] = []
    for (const file of components.filter((f) => f.endsWith(".tsx"))) {
      const source = read(file)
      const open = /<(\w+)\b[^<>]*?className=(?:"[^"]*"|\{[^<>]*?\})[^<>]*?>/g
      let match: RegExpExecArray | null
      while ((match = open.exec(source))) {
        if (!SMALL.test(match[0])) continue
        const rest = source.slice(match.index + match[0].length).split("<")[0]
        const clamped = /line-clamp-|leading-relaxed/.test(match[0])
        const sentence = /\{[^{}]*\b(reason|subtitle|description|tagline|notice|COMPLIANCE_NOTICE)\b[^{}]*\}/i.test(rest)
        if (clamped || sentence) offenders.push(`${rel(file)}: ${match[0].slice(0, 90)}`)
      }
    }
    expect(offenders).toEqual([])
  })
})


describe("original storefront foundations", () => {
  test("container and square shapes follow the original with relative units", () => {
    expect(css).toMatch(/--rf-content-max: 80rem;/)
    for (const name of ["btn", "tile", "pill", "modal"]) {
      expect(css).toContain(`--rf-radius-${name}: 0.125rem;`)
    }
  })

  test("literal layout metrics scale in rem, including legacy hero and modal sizes", () => {
    const px = Array.from(css.matchAll(/--rf-[\w-]+:\s*[\d.]+px(?=;)/g)).map(m => m[0])
    expect(px).toEqual([])
  })

  test("wide header tokens follow the archived 80px and 96px steps in rem", () => {
    expect(css).toMatch(/@media \(min-width: 1280px\) \{[^}]*:root \{[^}]*--rf-header-h: 5rem;/)
    expect(css).toMatch(/@media \(min-width: 1536px\) \{[^}]*:root \{[^}]*--rf-header-h: 6rem;/)
  })

  test("later lanes have separately imported style partials", () => {
    const layout = read(path.join(SRC, "app/layout.tsx"))
    for (const name of ["shell", "catalog", "product", "bag-checkout", "account"]) {
      expect(layout).toContain(`import "styles/original/${name}.css"`)
      expect(fs.existsSync(path.join(SRC, `styles/original/${name}.css`))).toBe(true)
    }
  })

})


// The home hero no longer preloads the gate art: it renders the approved banner's own picture, whose eager,
// high-priority img leads the markup (home-hero.unit.spec.tsx).

test("the cookie-hidden gate keeps lazy loading while the visible home hero is eager", () => {
  const gate = renderToStaticMarkup(createElement(HeroPicture))
  const hero = renderToStaticMarkup(createElement(HeroPicture, { priority: true }))
  expect(gate).toContain('loading="lazy"')
  expect(hero).toContain('loading="eager"')
})

test("the shared type scale follows the site's measured line boxes", () => {
  const config = read(path.join(STOREFRONT, "tailwind.config.js"))
  const sizes = {
    body: ["1rem", "1.5rem"],
    button: ["0.875rem", "1.25rem"],
    micro: ["0.75rem", "1rem"],
    nav: ["1.125rem", "1.75rem"],
    note: ["0.875rem", "1.25rem"],
    title: ["1.5rem", "2rem"],
    mono: ["0.75rem", "1rem"],
  }
  for (const [name, [size, lineHeight]] of Object.entries(sizes)) {
    expect(css).toContain(`--rf-fs-${name}: ${size};`)
    expect(config).toContain(`${name}: ["var(--rf-fs-${name})", { lineHeight: "${lineHeight}"`)
  }
  expect(config).toContain('letterSpacing: "0.0375rem"')
  expect(css).not.toMatch(/--rf-fs-prose:\s*0\./)
})
