// Share (in the topbar) and the absolutely placed Close button must share one top edge at every width, even when a
// long category and title wrap the breadcrumb to two or three lines. Close sits at the modal content's top padding;
// the topbar starts there too, so Share stays level only if the topbar aligns its items to the start, never centres
// them against a taller breadcrumb. Layout is proven by the lane's production captures; this pins the CSS contract.
import fs from "fs"
import path from "path"

const SRC = path.resolve(__dirname, "../../../../..")
const css = fs.readFileSync(path.join(SRC, "styles/original/product.css"), "utf8")

// Split the stylesheet into top-level blocks with the media query (or "" for base) each rule sits in.
function rules(): { media: string; selector: string; body: string }[] {
  const out: { media: string; selector: string; body: string }[] = []
  const src = css.replace(/\/\*[\s\S]*?\*\//g, "")
  let i = 0
  const walk = (end: number, media: string) => {
    while (i < end) {
      const open = src.indexOf("{", i)
      if (open < 0 || open >= end) return
      const head = src.slice(i, open).trim()
      if (head.startsWith("@media")) {
        let depth = 1
        let j = open + 1
        while (depth > 0) {
          if (src[j] === "{") depth++
          else if (src[j] === "}") depth--
          j++
        }
        i = open + 1
        walk(j - 1, head)
        i = j
      } else {
        const close = src.indexOf("}", open)
        out.push({ media, selector: head, body: src.slice(open + 1, close) })
        i = close + 1
      }
    }
  }
  walk(src.length, "")
  return out
}

function decl(body: string, prop: string): string | undefined {
  const m = body.match(new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+)`))
  return m?.[1].trim()
}

const all = rules()
const desktop = (m: string) => /min-width:\s*48rem/.test(m)

function value(selector: string, prop: string, media: (m: string) => boolean): string | undefined {
  let v: string | undefined
  for (const r of all) {
    if (!media(r.media)) continue
    if (!r.selector.split(",").map((s) => s.trim()).includes(selector)) continue
    v = decl(r.body, prop) ?? v
  }
  return v
}

describe("product topbar keeps Share level with Close", () => {
  it("aligns topbar items to the start in the base rule", () => {
    expect(value(".rf-product-topbar", "align-items", (m) => m === "")).toBe("flex-start")
  })

  it("no breakpoint re-centres the topbar items", () => {
    for (const r of all) {
      if (!/\.rf-product-topbar\b(?![-\w])/.test(r.selector)) continue
      const a = decl(r.body, "align-items")
      if (a) expect(a).toBe("flex-start")
    }
  })

  it("the topbar adds no top padding or margin of its own", () => {
    for (const r of all) {
      if (!/\.rf-product-topbar\b(?![-\w])/.test(r.selector)) continue
      const pb = decl(r.body, "padding-block")
      if (pb) expect(pb.split(/\s+/)[0]).toBe("0")
      expect(decl(r.body, "padding-top")).toBeUndefined()
      expect(decl(r.body, "margin-top")).toBeUndefined()
    }
  })

  it("Close sits exactly at the modal content's top padding on phones and from 768 px", () => {
    const base = (m: string) => m === ""
    expect(value(".rf-product-close", "top", base)).toBe(value(".rf-product-modal-content", "padding", base))
    expect(value(".rf-product-close", "top", desktop)).toBe(value(".rf-product-modal-content", "padding", desktop))
  })

  it("Share and Close keep the same 2.75rem height", () => {
    expect(value(".rf-product-utility", "min-height", (m) => m === "")).toBe("2.75rem")
  })
})
