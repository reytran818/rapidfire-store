import fs from "node:fs"
import path from "node:path"
import postcss from "postcss"

it("keeps the shared keyboard outline free on every arcade decoration", () => {
  const styles = ["globals.css", "original/catalog.css", "original/product.css"]
  const decorations: string[] = []
  for (const file of styles) {
    const css = postcss.parse(fs.readFileSync(path.join(process.cwd(), "src/styles", file), "utf8"))
    css.walkRules(rule => {
      if (!rule.selector.includes("data-rf-arcade")) return
      rule.walkDecls(declaration => {
        expect(declaration.prop).not.toMatch(/^outline(?:-|$)/)
        if (declaration.prop === "box-shadow") {
          // Decorative edges stay inside the element, leaving the shared 2px
          // focus ring outside. A future arcade selector must obey this too.
          expect(declaration.value).toMatch(/^inset\s/)
          decorations.push(rule.selector)
        }
      })
    })
  }
  expect(decorations.some(selector => selector.includes('data-testid="nav-menu-button"'))).toBe(true)
  expect(decorations.length).toBeGreaterThan(1)
})
