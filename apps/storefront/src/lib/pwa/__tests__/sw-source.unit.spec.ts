import { readFileSync } from "node:fs"
import { resolve } from "node:path"

it("the route handler for /sw.js reads the public worker and never lets it be cached", () => {
  const route = readFileSync(resolve(__dirname, "../../../app/api/sw/route.ts"), "utf8")
  expect(route).toContain('"public", "sw.js"')
  expect(route).toMatch(/no-store/)
})
