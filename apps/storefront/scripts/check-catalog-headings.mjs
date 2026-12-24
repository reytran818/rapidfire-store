import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import path from "node:path"

// Check actual server HTML without JavaScript or an age cookie. The dialog must not consume a page's h1.
// Called by verify-old-site-redirects.mjs against the built storefront it starts (the full gate), and runnable alone:
//   node scripts/check-catalog-headings.mjs http://127.0.0.1:<port>
export async function checkCatalogHeadings(origin) {
  const url = new URL(origin)
  assert.ok(["127.0.0.1", "localhost"].includes(url.hostname), "Use a loopback storefront")
  const sitemap = await fetch(`${origin}/sitemap.xml`, { redirect: "manual" }).then((response) => {
    assert.equal(response.status, 200)
    return response.text()
  })
  const catalog = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)]
    .map((match) => new URL(match[1]).pathname)
    .filter((path) => /^\/us(?:\/(?:store|brands|categories|products|deals)(?:\/.*)?)?\/?$/.test(path))
  const paths = [...new Set(["/us", "/us/store", "/us/brands", "/us/deals", "/us/search", ...catalog])]
  let checked = 0
  for (const route of paths) {
    const response = await fetch(new URL(route, origin), { signal: AbortSignal.timeout(60000), redirect: "manual" })
    assert.equal(response.status, 200, `${route}: page must render`)
    const html = await response.text()
    const headings = [...html.matchAll(/<h1\b[^>]*>[\s\S]*?<\/h1>/gi)]
    assert.equal(headings.length, 1, `${route}: exactly one page h1`)
    assert.ok(!/age-gate-title|Are you 21/i.test(headings[0][0]), `${route}: h1 belongs to page`)
    checked++
  }
  assert.ok(catalog.some((path) => path.includes("/products/")), "Sitemap must include catalog products")
  assert.ok(catalog.some((path) => path.includes("/categories/")), "Sitemap must include catalog categories")
  return checked
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const checked = await checkCatalogHeadings(process.argv[2] ?? "http://127.0.0.1:12011")
  console.log(`CATALOG HEADINGS PASS: ${checked} server-rendered routes, one page h1 each`)
}
