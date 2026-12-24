import { readFileSync } from "node:fs"
import { join } from "node:path"

// POST /admin/content/compliance-check is a mutating verb, so the staff gate wraps it in withStaffAuthorization, and the
// staff module refuses an allow-list role as soon as a guarded native TRANSACTION opens (modules/staff/authorization.ts).
// The route stays usable by the read-only `content` role only while every reader avoids guarded transactions.
// These structural checks supplement read-only.integration.spec.ts, which exercises the real gate and real readers.
const root = join(__dirname, "../../..")
const read = (rel: string) => readFileSync(join(root, rel), "utf8")

const WRITE = /\.(create|update|delete|softDelete|restore|upsert|remove|dismiss|emit)\w*\s*\(|\btransaction\s*\(|\.run\s*\(|Workflow\b|\.raw\(\s*[`'"]\s*(insert|update|delete)/i

describe("the compliance check reads without opening a staff transaction", () => {
  it.each([
    "lib/content-feed/load.ts",
    "lib/content-feed/build.ts",
    "lib/content-feed/new-since.ts",
    "lib/content-feed/post-check.ts",
    "api/admin/content/compliance-check/route.ts",
    "workflows/lab-data/load-products.ts",
  ])("%s has no write call", (file) => {
    const code = read(file).replace(/\/\/.*$/gm, "")
    expect(code).not.toMatch(WRITE)
  })

  it("appliedCoaProductIds only lists", () => {
    const code = read("api/admin/lab-data/helpers.ts")
    const start = code.indexOf("export async function appliedCoaProductIds")
    const body = code.slice(start, code.indexOf("export function serializeProduct"))
    expect(body).toMatch(/listCoaExtractions/)
    expect(body).not.toMatch(WRITE)
  })

  it("the raw selects in loadMovements are select statements", () => {
    const code = read("lib/content-feed/load.ts")
    for (const m of code.matchAll(/db\.raw\(\s*`([^`]*)`/g)) expect(m[1].trim()).toMatch(/^select\b/i)
  })
})
