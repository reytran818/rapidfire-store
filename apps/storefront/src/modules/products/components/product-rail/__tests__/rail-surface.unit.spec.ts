import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import postcss from "postcss"

// Check the shared surface contract, including both ends of the gradient.
// Browser QA also checks computed colours and real scroll bounds.
const css = postcss.parse(readFileSync(resolve(process.cwd(), "src/styles/globals.css"), "utf8"))
const declarations = (selector: string) => {
  const values: Record<string, string> = {}
  css.walkRules((rule) => {
    if (rule.selector.split(",").map((s) => s.trim()).includes(selector)) {
      rule.walkDecls((decl) => { values[decl.prop] = decl.value })
    }
  })
  return values
}

it.each(["canvas", "panel", "panel-raised", "panel-sunken"])("fades into the nearest %s surface with a matching transparent endpoint", (surface) => {
  const variables = { ...declarations(":root"), ...declarations(`.bg-${surface}`) }
  const fade = declarations(".rf-rail-fade")
  expect(variables["--rf-rail-surface"]).toBe(`var(--rf-${surface})`)
  expect(fade["--tw-gradient-from"]).toBe("oklch(var(--rf-rail-surface) / 1) var(--tw-gradient-from-position)")
  expect(fade["--tw-gradient-to"]).toBe("oklch(var(--rf-rail-surface) / 0) var(--tw-gradient-to-position)")
})

it.each([
  "src/modules/products/components/product-rail/rail-scroller.tsx",
])("uses the inherited surface for every fade in %s", (file) => {
  const source = readFileSync(resolve(process.cwd(), file), "utf8")
  expect(source).toContain("rf-rail-fade")
  expect(source).not.toContain("from-canvas")
  expect(source).not.toContain("to-transparent")
  expect(source).toContain('"opacity-100" : "opacity-0"')
})

it("keeps cards above decorative fades and below the existing arrows", () => {
  const rail = declarations(".rf-catalog-rail .snap-rail")
  const tokens = declarations(":root")
  const fade = Number(tokens["--rf-z-fade"])
  const arrow = Number(tokens["--rf-z-arrow"])
  expect(rail.position).toBe("relative")
  expect(rail["z-index"]).toBe("calc(var(--rf-z-fade) + 1)")
  expect(fade + 1).toBeLessThan(arrow)
})

it.each(["content", "sheet"])("the %s overlay scopes its rails to its panel surface", (component) => {
  const source = readFileSync(resolve(process.cwd(), `src/modules/common/components/overlay/${component}.tsx`), "utf8")
  expect(source).toMatch(/className=[\s\S]*?bg-panel/)
  expect(declarations(".bg-panel")["--rf-rail-surface"]).toBe("var(--rf-panel)")
})
