import { readdirSync, readFileSync, existsSync } from "fs"
import { join } from "path"

// Source scan: every offset-paged admin page must step back when an action empties its page.
// The pure helper is tested in paging.unit.spec.ts; this guards the wiring the original bug was in.
const ROUTES = join(__dirname, "..", "..", "..", "admin", "routes")

// Pages that page by offset but legitimately need no step-back effect (they always render their paging controls).
// friend-rewards lists every claim in every state, so a refusal never empties a page.
const EXEMPT = new Set(["lab-data", "deliveries", "friend-rewards"])

const pages = readdirSync(ROUTES)
  .map((dir) => ({ dir, file: join(ROUTES, dir, "page.tsx") }))
  .filter((p) => existsSync(p.file))
  .map((p) => ({ ...p, src: readFileSync(p.file, "utf8") }))

const paged = pages.filter((p) => /setOffset\(/.test(p.src) && !EXEMPT.has(p.dir))

const CALL = /offsetAfterEmptyPage\(\s*offset\s*,\s*([^,]+?)\s*,\s*([^,]+?)\s*,\s*PAGE\s*\)/

describe("paged admin pages step back from an emptied page", () => {
  it("finds the eleven known paged pages (a new one is checked automatically)", () => {
    expect(paged.map((p) => p.dir).sort()).toEqual(
      [
        "abandoned-carts", "affiliates", "buying", "cashapp-payments", "email-log", "inventory-ledger",
        "low-stock", "packing-list", "reviews", "staff", "visitors",
      ].sort()
    )
  })

  it.each(paged.map((p) => [p.dir, p] as const))("%s imports and calls offsetAfterEmptyPage with its offset, row count and count", (_dir, p) => {
    expect(p.src).toMatch(/import\s*\{[^}]*\boffsetAfterEmptyPage\b[^}]*\}\s*from\s*["'][^"']*lib\/admin\/paging["']/)
    const m = p.src.match(CALL)
    expect(m).not.toBeNull()
    const [, rows, count] = m!
    expect(rows).toMatch(/\.length$/)
    expect(count).toMatch(/\bcount$/)
    // the row field and the count come from the same query result
    expect(rows.replace(/\.length$/, "").split(".")[0].replace("?", "")).toBe(count.split(".")[0].replace("?", ""))
    // the result is applied
    expect(p.src).toMatch(/if\s*\(back\s*!==\s*null\)\s*setOffset\(back\)/)
  })

  it.each(paged.filter((p) => /keepPreviousData/.test(p.src)).map((p) => [p.dir, p] as const))(
    "%s keeps previous data while loading, so it waits for !isFetching before stepping back",
    (_dir, p) => {
      const effect = p.src.slice(p.src.indexOf("useEffect(", p.src.indexOf("offsetAfterEmptyPage(") - 400))
      const body = effect.slice(0, effect.indexOf("}, ["))
      expect(body).toMatch(/!\s*(\w+\.)?isFetching/)
      expect(effect.slice(effect.indexOf("}, ["), effect.indexOf("])") + 2)).toMatch(/isFetching/)
    }
  )
})
