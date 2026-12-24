/**
 * @jest-environment jsdom
 */
import { readdirSync, readFileSync, statSync } from "fs"
import { join, relative, resolve } from "path"
import { applyTheme } from "@lib/util/theme"

// One theme model for the whole storefront (owner, 2026-12-02: light first).
// Light is the default with NO attribute and NO device query. `applyTheme("light")`
// and a first visit leave `data-theme` unset, so a rule that waits for
// `[data-theme="light"]` or for a device that prefers light never runs for them.
// Dark styles apply ONLY under `[data-theme="dark"]`.
const ROOT = resolve(__dirname, "../../..")

function walk(dir: string, ext: RegExp, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "__tests__" || name === "node_modules" || name.startsWith(".")) continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path, ext, out)
    else if (ext.test(name) && !/\.spec\./.test(name)) out.push(path)
  }
  return out
}

// Every stylesheet plus every source file that can carry inline CSS or a media query
// (template-literal styles in route handlers, the offline page, the service worker).
const files = [
  ...walk(join(ROOT, "src"), /\.(css|tsx?|mjs|js)$/),
  ...walk(join(ROOT, "public"), /\.(css|html|js)$/),
  join(ROOT, "tailwind.config.js"),
]

const offenders = (pattern: RegExp) =>
  files.filter((file) => pattern.test(readFileSync(file, "utf8"))).map((file) => relative(ROOT, file))

describe("light is the default and dark is opt-in only", () => {
  it("never chooses colours from the device setting", () => {
    expect(offenders(/prefers-color-scheme/)).toEqual([])
  })

  it("never waits for an explicit light attribute or styles the absence of dark", () => {
    expect(offenders(/data-theme\s*=\s*["']?light/)).toEqual([])
    expect(offenders(/:not\(\s*\[data-theme/)).toEqual([])
  })

  it("gives tokens that carry their own alpha that alpha in hand-written CSS", () => {
    // tailwind.config.js WITH_ALPHA: the dark values of these tokens are only right with --rf-<name>-a.
    expect(offenders(/oklch\(var\(--rf-(hairline|fg-muted|fg-faint|overlay)\)\)/)).toEqual([])
  })

  it("routes every Tailwind dark variant through the explicit dark attribute", () => {
    const config = jest.requireActual(join(ROOT, "tailwind.config.js"))
    expect(config.darkMode).toEqual(["selector", '[data-theme="dark"]'])
  })

  it("only ever sets the dark attribute; Light removes it", () => {
    applyTheme("dark")
    expect(document.documentElement.dataset.theme).toBe("dark")
    applyTheme("light")
    expect(document.documentElement.hasAttribute("data-theme")).toBe(false)
  })
})

describe("brand tiles follow the model (home grid and Brand Wall)", () => {
  const style = document.createElement("style")
  // jsdom ignores @apply and Tailwind layers; the plain rules are what matter here.
  style.textContent = readFileSync(join(ROOT, "src/styles/original/catalog.css"), "utf8").replace(/@apply[^;]*;/g, "")
  const host = document.createElement("div")
  host.innerHTML = `<a class="rf-brand-card"><img alt="" /><span>Brand</span></a>`

  beforeAll(() => {
    document.head.append(style)
    document.body.append(host)
  })
  afterAll(() => {
    style.remove()
    host.remove()
    applyTheme("light")
  })

  const WHITE = /^(white|rgb\(255, 255, 255\))$/
  const look = () => ({
    img: getComputedStyle(host.querySelector("img")!).filter,
    // jsdom drops oklch(var(...)) values, so the tile is judged by its logo filter and ink.
    ink: getComputedStyle(host.querySelector("a")!).color,
  })

  it("is the white tile with inverted logos on a first visit and after Dark then Light", () => {
    applyTheme("light")
    const first = look()
    expect(first.img).toBe("invert(1)")
    expect(first.ink).not.toMatch(WHITE)
    applyTheme("dark")
    applyTheme("light")
    expect(look()).toEqual(first)
  })

  it("is the black tile with white logos only after an explicit Dark choice", () => {
    applyTheme("dark")
    const dark = look()
    expect(dark.img).toBe("none")
    expect(dark.ink).toMatch(WHITE)
  })
})
