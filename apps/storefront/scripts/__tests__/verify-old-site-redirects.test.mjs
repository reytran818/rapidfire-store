import assert from "node:assert/strict"
import { test } from "node:test"
import http from "node:http"
import { readFile } from "node:fs/promises"
import { collectionRedirects, walkRedirectMap } from "../verify-old-site-redirects.mjs"

const response = (status, location, body = "<h1>Catalog page</h1>") => new Response(body, { status, headers: location ? { location } : {} })

test("checks each source manually and requires its first destination to be 200", async () => {
  const calls = []
  const result = await walkRedirectMap({ "/lobby/products/old": "/us/products/new", "/lobby/category/flower": "/us/categories/flower" }, "http://localhost:12011", async (url, options) => {
    calls.push([url.pathname, options.redirect])
    return url.pathname.startsWith("/lobby/") ? response(301, url.pathname.includes("products") ? "/us/products/new" : "/us/categories/flower") : response(200)
  })
  assert.deepEqual(result, { checked: 2, destinations: 2, failures: [] })
  assert.ok(calls.every(([, mode]) => mode === "manual"))
})

test("reports chains, loops, wrong targets and streamed not-found pages", async () => {
  for (const bad of [() => response(308, "/us/store"), () => response(404), () => response(200, null, 'NEXT_HTTP_ERROR_FALLBACK;404')]) {
    const result = await walkRedirectMap({ "/lobby/products/old": "/us/products/new" }, "http://localhost:12011", async (url) => url.pathname.startsWith("/lobby/") ? response(301, "/us/products/new") : bad())
    assert.equal(result.failures.length, 2)
  }
  const result = await walkRedirectMap({ "/lobby": "/us" }, "http://localhost:12011", async () => response(301, "/lobby"))
  assert.equal(result.failures.length, 2)
})

test("refuses a nonlocal origin without making requests", async () => {
  await assert.rejects(() => walkRedirectMap({}, "https://example.com", async () => { throw new Error("Must not fetch") }), /loopback/)
})


test("checks GET and HEAD for every map entry, including collection fallbacks", async () => {
  const seen = []
  const map = { "/lobby": "/us", "/collections/example": "/us/store", "/us/collections/example": "/us/store" }
  const result = await walkRedirectMap(map, "http://localhost:12011", async (url, options) => {
    seen.push([url.pathname, options.method])
    return map[url.pathname] ? response(301, map[url.pathname]) : response(200)
  })
  assert.equal(result.checked, 3)
  assert.deepEqual(result.failures, [])
  for (const source of Object.keys(map)) {
    for (const method of ["GET", "HEAD"]) assert.ok(seen.some(([path, verb]) => path === source && verb === method))
  }
})

test("rejects even a 200 destination carrying a redirect Location", async () => {
  const result = await walkRedirectMap({ "/lobby": "/us" }, "http://localhost:12011", async (url) => url.pathname === "/lobby" ? response(301, "/us") : response(200, "/us/store"))
  assert.ok(result.failures.length > 0)
})


test("rejects destination-page redirects after a 200 stream begins", async () => {
  for (const body of ['NEXT_REDIRECT;replace;/us/store;307;', '<meta http-equiv="refresh" content="0;url=/us/store">']) {
    const result = await walkRedirectMap({ "/lobby": "/us" }, "http://localhost:12011", async (url) => url.pathname === "/lobby" ? response(301, "/us") : response(200, null, body))
    assert.equal(result.failures.length, 2)
  }
})

test("rejects empty successful destinations without server-rendered page content", async () => {
  for (const body of ["", "ok", "<html><body></body></html>"]) {
    const result = await walkRedirectMap({ "/lobby": "/us" }, "http://localhost:12011", async (url) =>
      url.pathname === "/lobby" ? response(301, "/us") : response(200, null, body))
    assert.equal(result.failures.length, 1, "GET requires page content; HEAD has no body")
  }
})


test("walks dotted and encoded-dot collection fixtures with one permanent hop for GET and HEAD", async () => {
  const seen = []
  for (const handle of ["example.v2", "example%2ev2", "example%2Ev2", "example.svg"]) {
    for (const prefix of ["/collections/", "/us/collections/", "/US/collections/", "/usa/collections/", "/123/collections/", "/us-west/collections/", "/u.s.a/collections/", "/usa%2Fwest/collections/", "/usa%5Cwest/collections/"]) {
      for (const suffix of ["", "/"]) assert.equal(collectionRedirects[`${prefix}${handle}${suffix}`], "/us/store")
    }
  }
  const result = await walkRedirectMap(collectionRedirects, "http://localhost:12021", async (url, options) => {
    seen.push([url.pathname, options.method])
    return collectionRedirects[url.pathname] ? response(301, collectionRedirects[url.pathname]) : response(200)
  })
  assert.equal(result.checked, Object.keys(collectionRedirects).length)
  assert.deepEqual(result.failures, [])
  for (const source of Object.keys(collectionRedirects)) {
    for (const method of ["GET", "HEAD"]) assert.ok(seen.some(([path, verb]) => path === source && verb === method))
  }
  const chained = await walkRedirectMap(collectionRedirects, "http://localhost:12021", async (url) =>
    collectionRedirects[url.pathname] ? response(307, "/us/collections/example.v2") : response(200))
  assert.equal(chained.failures.length, Object.keys(collectionRedirects).length * 2)
})

test("includes encoded-separator collection handles in the GET and HEAD walker matrix", async () => {
  const seen = []
  for (const handle of ["example%2Fv2", "example%2fv2.svg", "example%2Fv2%2Esvg", "%2Fexample", "example%2F", "example%2Fv2%2Fv3.svg", "example%5Cv2.svg", "example%252Fv2.svg"]) {
    for (const prefix of ["/collections/", "/us/collections/", "/US/collections/", "/us/%63ollections/", "/usa/collections/", "/123/collections/", "/us-west/collections/", "/u.s.a/collections/", "/usa%2Fwest/collections/", "/usa%5Cwest/collections/", "/usa/%63ollections/", "/%75sa/collections/"]) {
      for (const suffix of ["", "/"]) assert.equal(collectionRedirects[`${prefix}${handle}${suffix}`], "/us/store")
    }
  }
  const result = await walkRedirectMap(collectionRedirects, "http://localhost:12031", async (url, options) => {
    seen.push([url.pathname, options.method])
    return collectionRedirects[url.pathname] ? response(301, collectionRedirects[url.pathname]) : response(200)
  })
  assert.deepEqual(result.failures, [])
  for (const source of Object.keys(collectionRedirects)) {
    for (const method of ["GET", "HEAD"]) assert.ok(seen.some(([path, verb]) => path === source && verb === method))
  }
})


test("checks configured-host legacy and every collection redirect through loopback for GET and HEAD", async () => {
  for (const host of ["shop.example.com", " SHOP.EXAMPLE.COM ", "127.1"]) {
    const canonical = host.trim() === "127.1" ? "127.0.0.1" : "shop.example.com"
    const map = { "/lobby": "/us", "/lobby/category/flower?tier=top&utm_source=example": "/us/categories/flower?tier=top&utm_source=example", ...collectionRedirects }
    const seen = []
    const result = await walkRedirectMap(map, "http://127.0.0.1:12011", async (url, options) => {
      assert.equal(url.origin, "http://127.0.0.1:12011", "all network requests stay on the lane")
      assert.equal(options.redirect, "manual")
      seen.push([url.pathname + url.search, options.method, options.headers?.host])
      const destination = map[url.pathname + url.search]
      if (destination) return response(301, `https://${canonical}${destination}`)
      assert.equal(options.headers?.host, canonical, "destination requests avoid another host redirect")
      return response(200)
    }, host)
    assert.deepEqual(result, { checked: Object.keys(map).length, destinations: 3, failures: [] })
    for (const source of Object.keys(map)) {
      for (const method of ["GET", "HEAD"]) assert.ok(seen.some(([path, verb]) => path === source && verb === method))
    }
    for (const target of new Set(Object.values(map))) {
      for (const method of ["GET", "HEAD"]) assert.equal(seen.filter(([path, verb, host]) => path === target && verb === method && host === canonical).length, 1)
    }
  }
})

test("rejects wrong canonical origins without requesting their destinations", async () => {
  for (const target of ["https://other.example.com/us", "http://shop.example.com/us", "https://shop.example.com:444/us", "https://user@shop.example.com/us", "http://127.0.0.1:12011/us", "/us"]) {
    const seen = []
    const result = await walkRedirectMap({ "/lobby": "/us" }, "http://127.0.0.1:12011", async (url) => {
      seen.push(url.pathname)
      return response(301, target)
    }, "shop.example.com")
    assert.equal(result.failures.length, 2)
    assert.deepEqual(seen, ["/lobby", "/lobby"])
  }
})

test("validates canonical configuration and unsafe map entries before making requests", async () => {
  const request = async () => { assert.fail("Must not fetch") }
  for (const host of ["https://shop.example.com", "shop.example.com/path", "shop.example.com:443"]) {
    await assert.rejects(() => walkRedirectMap({}, "http://127.0.0.1:12011", request, host), /CANONICAL_HOST/)
  }
  for (const unsafe of ["https://other.example.com/us", "//other.example.com/us", "/\\other.example.com/us", "/a/..//other.example.com/us"]) {
    await assert.rejects(() => walkRedirectMap({ "/a": "/us", [unsafe]: "/us" }, "http://127.0.0.1:12011", request, "shop.example.com"), /Unsafe redirect map/)
    await assert.rejects(() => walkRedirectMap({ "/a": "/us", "/lobby": unsafe }, "http://127.0.0.1:12011", request, "shop.example.com"), /Unsafe redirect map/)
  }
})


test("sends the canonical Host over real loopback HTTP for GET and HEAD", async () => {
  // This unit-test listener runs before the gate starts its catalog stub.
  const port = process.env.LANE_BACKEND_PORT ?? process.env.LANE_STOREFRONT_PORT ?? "12011"
  assert.match(port, /^12\d{3}$/)
  const origin = `http://127.0.0.1:${port}`
  const calls = []
  const server = http.createServer((req, res) => {
    calls.push([req.url, req.method, req.headers.host])
    if (req.url === "/lobby") {
      res.writeHead(301, { location: "https://shop.example.com/us" })
    } else if (req.headers.host === "shop.example.com") {
      res.writeHead(200)
    } else {
      res.writeHead(301, { location: "https://shop.example.com/us" })
    }
    res.end("<h1>Catalog page</h1>")
  })
  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(Number(port), "127.0.0.1", resolve)
  })
  try {
    const result = await walkRedirectMap({ "/lobby": "/us" }, origin, undefined, "shop.example.com")
    assert.equal(result.failures.length, 0)
    assert.deepEqual(calls, [
      ["/lobby", "GET", `127.0.0.1:${port}`], ["/us", "GET", "shop.example.com"],
      ["/lobby", "HEAD", `127.0.0.1:${port}`], ["/us", "HEAD", "shop.example.com"],
    ])
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
})

test("offline catalog covers every mapped product, category and brand without lab data or remote images", async () => {
  const { createRedirectCatalog } = await import("../redirect-catalog-stub.mjs")
  const redirects = JSON.parse(await readFile(new URL("../../src/lib/redirects/generated/redirects.json", import.meta.url), "utf8"))
  const catalog = createRedirectCatalog(redirects)
  const get = (path) => catalog.respond(new URL(path, "http://example.com"), "GET").body
  const products = get("/store/products?limit=10000").products
  assert.ok(products.length > 100, "exercise the paginated catalog crawl")
  for (const target of new Set(Object.values(redirects))) {
    const [, , kind, handle] = target.split("/")
    if (kind === "products") assert.equal(get(`/store/products?handle=${handle}`).products[0]?.handle, handle)
    if (kind === "categories") assert.equal(get(`/store/product-categories?handle=${handle}`).product_categories[0]?.handle, handle)
    if (kind === "brands" && handle) assert.ok(products.some((p) => p.strain_profile.brands.includes(handle)), target)
  }
  for (const product of products) {
    assert.equal(product.thumbnail, null)
    assert.deepEqual(Object.keys(product.strain_profile), ["brands"])
    assert.match(product.title, /^Verification product /)
  }
  const first = get("/store/products?limit=3")
  const next = get("/store/products?limit=3&offset=3")
  assert.equal(first.count, products.length)
  assert.deepEqual([...first.products, ...next.products], products.slice(0, 6))
  assert.deepEqual(get(`/store/products?id%5B0%5D=${products[3].id}`).products, [products[3]])
  const category = products[0].categories[0]
  assert.ok(get(`/store/products?category_id%5B0%5D=${category.id}`).products.every((p) => p.categories[0].id === category.id))
  assert.deepEqual(get("/store/products?handle=unknown").products, [])
  assert.deepEqual(get("/store/product-categories?handle=unknown").product_categories, [])
  assert.equal(get("/store/regions").regions[0].countries[0].iso_2, "us")
  assert.deepEqual(get("/store/deals"), { deals: [] })
  assert.deepEqual(get("/store/payment-providers"), { payment_providers: [] })
  assert.equal(get("/store/affiliates/config").program_enabled, false)
})

test("offline catalog uses only its loopback lane port, rejects unhandled requests and releases its listener", async () => {
  const { startRedirectCatalogStub, catalogStubEnvironment } = await import("../redirect-catalog-stub.mjs")
  const port = Number(process.env.LANE_BACKEND_PORT ?? 12010)
  const origin = `http://127.0.0.1:${port}`
  const stub = await startRedirectCatalogStub({ port })
  try {
    const env = catalogStubEnvironment(origin)
    for (const key of ["NEXT_PUBLIC_MEDUSA_BACKEND_URL", "MEDUSA_BACKEND_URL", "MEDUSA_BACKEND_URL_INTERNAL"]) assert.equal(env[key], origin)
    assert.equal(env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY, "pk_redirect_verification")
    assert.equal((await fetch(`${origin}/store/regions`)).status, 200)
    stub.assertHandled()
    assert.equal((await fetch(`${origin}/store/unexpected`)).status, 501)
    assert.equal((await fetch(`${origin}/store/products`, { method: "POST" })).status, 405)
    assert.throws(() => stub.assertHandled(), /Unhandled verification catalog requests/)
    await assert.rejects(() => startRedirectCatalogStub({ port }), /EADDRINUSE/)
  } finally {
    await stub.close()
  }
  const replacement = await startRedirectCatalogStub({ port })
  await replacement.close()
  for (const bad of ["https://example.com", "http://127.0.0.1:9100", "http://user@127.0.0.1:12010"]) {
    assert.throws(() => catalogStubEnvironment(bad), /loopback/)
  }
})

test("built walker refuses an occupied port before contacting an existing service", async () => {
  const { assertStorefrontPortAvailable } = await import("../verify-old-site-redirects.mjs")
  const port = Number(process.env.LANE_BACKEND_PORT ?? 12010)
  const origin = `http://127.0.0.1:${port}`
  const calls = []
  const server = http.createServer((request, response) => {
    calls.push(request.url)
    response.end("Existing service")
  })
  await new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(port, "127.0.0.1", resolve)
  })
  try {
    await assert.rejects(() => assertStorefrontPortAvailable(origin), /EADDRINUSE/)
    assert.deepEqual(calls, [])
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
  await assertStorefrontPortAvailable(origin)
})
