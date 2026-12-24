import fs from "node:fs"
import path from "node:path"

// DECISIONS.md "Stylesheets are inlined again: a first visit paints sooner" (2026-12-11, lane speed-catalog-pages-fix1),
// which supersedes "Stylesheets are linked, not inlined". Measured cold first paint on a phone profile: linked CSS was
// 480 to 660 ms slower on Slow 4G and 180 to 420 ms slower on Fast 4G, a render-blocking round trip no preload can remove.
it("keeps Next's inlineCss on so a first visit paints from the HTML alone", () => {
  const config = fs.readFileSync(path.join(__dirname, "..", "next.config.js"), "utf8")
  const code = config.replace(/\/\/.*$/gm, "")
  expect(code).toMatch(/inlineCss:\s*true/)
  expect(code).not.toMatch(/inlineCss:\s*false/)
})
