import { NextRequest } from "next/server"

process.env.NEXT_PUBLIC_MEDUSA_BACKEND_URL = "http://127.0.0.1:12050"
process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY = "test-key"
process.env.NEXT_PUBLIC_DEFAULT_REGION = "us"
jest.mock("next/dist/server/app-render/async-local-storage", () => {
  Object.assign(globalThis, { AsyncLocalStorage: jest.requireActual("node:async_hooks").AsyncLocalStorage })
  return jest.requireActual("next/dist/server/app-render/async-local-storage")
})
let middleware: typeof import("../../../middleware").middleware
beforeAll(async () => { middleware = (await import("../../../middleware")).middleware })

const originalFetch = global.fetch
const canonicalHost = process.env.CANONICAL_HOST
beforeEach(() => {
  delete process.env.CANONICAL_HOST
  global.fetch = jest.fn(async () => new Response(JSON.stringify({ regions: [{ id: "reg_test", countries: [{ iso_2: "us" }] }] })))
})
afterEach(() => {
  global.fetch = originalFetch
  if (canonicalHost === undefined) delete process.env.CANONICAL_HOST
  else process.env.CANONICAL_HOST = canonicalHost
})

it("rewrites legacy paths internally without reflecting Host into a Location", async () => {
  const response = await middleware(new NextRequest("http://localhost:12051/lobby", { headers: { host: "evil.example.com" } }))
  expect(response.headers.get("location")).toBeNull()
  expect(response.headers.get("x-middleware-rewrite")).toBe("http://localhost:12051/api/old-site-redirect")
  expect(response.headers.get("x-middleware-request-x-rf-old-site-path")).toBe("/lobby")
})

it.each(["GET", "HEAD"])("redirects legacy collections for %s without a reachable backend or a warm region cache", async (method) => {
  global.fetch = jest.fn(async () => { throw new Error("Backend is offline") })
  await jest.isolateModulesAsync(async () => {
    const { middleware: coldMiddleware } = await import("../../../middleware")
    const { adapter } = await import("next/dist/server/web/adapter")
    const { GET, HEAD } = await import("../../../app/api/old-site-redirect/route")
    for (const path of ["/lobby", "/collections/example", "/us/collections/example.svg", "/usa%5Cwest/collections/example.v2/", "/usa%5Cwest/collections/example%252Fv2.svg", "/usa%5Cwest/collections/example%2ev2", "/usa%2Fwest/collections/example%2Fv2.svg"]) {
      for (const canonical of [undefined, "shop.example.com"]) {
        if (canonical) process.env.CANONICAL_HOST = canonical
        else delete process.env.CANONICAL_HOST
        const { response } = await adapter({
          page: "/middleware",
          request: { url: `https://old.example.com${path}?utm_source=test&token=discarded`, method, headers: { host: "old.example.com" }, nextConfig: { skipMiddlewareUrlNormalize: true } } as never,
          handler: coldMiddleware,
        })
        let final = response
        if (!canonical) {
          expect(response.headers.get("x-middleware-rewrite")).toBe("https://old.example.com/api/old-site-redirect")
          final = (method === "HEAD" ? HEAD : GET)(new NextRequest("https://old.example.com/api/old-site-redirect", {
            method,
            headers: { "x-rf-old-site-path": response.headers.get("x-middleware-request-x-rf-old-site-path")! },
          }))
        }
        expect(final.status).toBe(301)
        expect(final.headers.get("location")).toBe(`${canonical ? "https://shop.example.com" : ""}${path === "/lobby" ? "/us" : "/us/store"}?utm_source=test`)
        expect(final.headers.has("set-cookie")).toBe(false)
      }
    }
    expect(global.fetch).not.toHaveBeenCalled()
  })
})

it.each(["/api/email/unsubscribe?t=test-token", "/us/account", "/us/checkout", "/lobby"])("passes POST %s through before any region fetch or redirect", async (path) => {
  process.env.CANONICAL_HOST = "shop.example.com"
  const response = await middleware(new NextRequest(`http://localhost:12051${path}`, { method: "POST", headers: { host: "old.example.com", "next-action": "4f" } }))
  expect(response.headers.get("x-middleware-next")).toBe("1")
  expect(response.headers.get("location")).toBeNull()
  expect(global.fetch).not.toHaveBeenCalled()
})

describe("addresses nobody has never become a stored page", () => {
  const known = (body: object) => { global.fetch = jest.fn(async () => new Response(JSON.stringify({ regions: [{ id: "reg_test", countries: [{ iso_2: "us" }] }], ...body }))) }
  const ask = (path: string, method = "GET", headers = {}) => middleware(new NextRequest(`https://127.0.0.1:8000${path}`, { method, headers }))
  const isTheUnstored404 = (response: Response) => {
    expect(response.status).toBe(404)
    expect(response.headers.get("x-middleware-rewrite")).toMatch(/\/api\/unknown-address$/)
    expect(response.headers.get("cache-control")).toMatch(/^private, .*no-store/)
  }

  it.each(["GET", "HEAD"])("%s: products, categories, brands and legal pages, with or without a dot", async (method) => {
    known({ products: [], product_categories: [], exists: false })
    for (const path of ["/us/products/none-1", "/us/products/none.2", "/us/categories/none.3", "/us/categories/none/4.x", "/us/brands/none.5", "/US/products/none-6", "/us/legal/none-7", "/us/legal/none.8", "/us/products/%E0%A4%A"]) {
      isTheUnstored404(await ask(path, method))
    }
  })

  it("a real address passes, with a dot too, and so does every address while the backend cannot answer", async () => {
    known({ products: [{ id: "p" }], product_categories: [{ id: "c" }], exists: true })
    const real = ["/us/products/real.1", "/us/products/real-2", "/us/categories/real.3", "/us/brands/real.4"]
    for (const path of real) expect((await ask(path)).headers.get("x-middleware-next")).toBe("1")
    global.fetch = jest.fn(async () => { throw new Error("Backend is offline") })
    for (const path of ["/us/products/offline.1", "/us/products/offline-2", "/us/legal/terms"]) expect((await ask(path)).headers.get("x-middleware-next")).toBe("1")
  })

  it.each([{ "next-action": "4f" }, { "content-type": "multipart/form-data; boundary=x" }, { "content-type": "application/x-www-form-urlencoded" }])(
    "an action posted on a page (%o) never waits for this check", async (headers) => {
      for (const path of ["/us/products/posted-1", "/us/products/posted.2", "/us/legal/posted-3"]) expect((await ask(path, "POST", headers)).headers.get("x-middleware-next")).toBe("1")
      expect(global.fetch).not.toHaveBeenCalled()
    })

  it("the data address of the older kind of page is unknown too, for a real product as well", async () => {
    known({ products: [{ id: "p" }] })
    isTheUnstored404(await ask("/_next/data/build-1/us/products/real-1.json"))
    isTheUnstored404(await ask("/_next/data/build-1/us/products/real-1.json", "POST", { "next-action": "4f" }))
  })

  it.each(["PUT", "PATCH", "DELETE", "POST"])("a page does not answer a plain %s: Next would render and store one", async (method) => {
    for (const path of ["/us/products/none-1", "/us/store", "/zz/store", "/us/collections/example.v2", "/lobby"]) {
      const response = await ask(path, method, { "content-type": "application/json" })
      expect(response.status).toBe(405)
      expect(response.headers.get("allow")).toBe("GET, HEAD, POST, OPTIONS")
      expect(response.headers.get("location")).toBeNull()
    }
    expect(global.fetch).not.toHaveBeenCalled()
    expect((await ask("/api/shell", method)).headers.get("x-middleware-next")).toBe("1")
  })
})

it("passes private GET through on an old host", async () => {
  process.env.CANONICAL_HOST = "shop.example.com"
  const response = await middleware(new NextRequest("http://localhost:12051/us/account/auth/google/callback", { headers: { host: "old.example.com" } }))
  expect(response.headers.get("x-middleware-next")).toBe("1")
  expect(response.headers.get("location")).toBeNull()
  expect(global.fetch).not.toHaveBeenCalled()
})

it.each(["GET", "HEAD"])("redirects an old-host /store %s straight to the selected country", async (method) => {
  process.env.CANONICAL_HOST = "shop.example.com"
  const response = await middleware(new NextRequest("http://localhost:12051/store?sort=price", { method, headers: { host: "old.example.com" } }))
  expect(response.status).toBe(301)
  expect(response.headers.get("location")).toBe("https://shop.example.com/us/store?sort=price")
})

it("runs through Next's middleware adapter without an invalid relative URL", async () => {
  const { adapter } = await import("next/dist/server/web/adapter")
  const result = await adapter({
    page: "/middleware",
    request: { url: "http://localhost:12051/lobby", method: "GET", headers: { host: "evil.example.com" }, nextConfig: { skipMiddlewareUrlNormalize: true } } as never,
    handler: middleware,
  })
  expect(result.response.headers.get("x-middleware-rewrite")).toBe("http://localhost:12051/api/old-site-redirect")
})

it("keeps ordinary country redirects relative when canonical enforcement is off", async () => {
  const response = await middleware(new NextRequest("http://localhost:12051/store?sort=price", { headers: { host: "evil.example.com" } }))
  expect(response.headers.get("location")).toBeNull()
  expect(response.headers.get("x-middleware-rewrite")).toBe("http://localhost:12051/api/old-site-redirect")
  expect(response.headers.get("x-middleware-request-x-rf-old-site-country")).toBe("us")
})


const privateSegments = [...jest.requireActual("../../seo/site").PRIVATE_SEGMENTS, "orders", "cashapp", "crypto"] as string[]
const privatePaths = privateSegments.flatMap((segment) => [
  `/${segment}?q=private-text`, `/us/${segment}?q=private-text`, `/ca/${segment}/nested?token=test`,
  `/US/${segment.toUpperCase()}/`, `/us/%${segment.charCodeAt(0).toString(16)}${segment.slice(1)}`,
  `/not-a-country/${segment}/nested`, `/usa/${segment}?q=private-text`,
  `/us%2f${segment}/nested`, `/us//${segment}/nested`, `/lobby/${segment}/nested`,
])
it.each(privatePaths)("passes private path %s through for GET and HEAD without region lookup", async (path) => {
  process.env.CANONICAL_HOST = "shop.example.com"
  for (const method of ["GET", "HEAD"]) {
    const response = await middleware(new NextRequest(`http://localhost:12051${path}`, { method, headers: { host: "old.example.com" } }))
    expect(response.headers.get("x-middleware-next")).toBe("1")
    expect(response.headers.get("location")).toBeNull()
    expect(response.headers.get("x-middleware-rewrite")).toBeNull()
    expect(global.fetch).not.toHaveBeenCalled()
  }
})

it("rejects invalid canonical configuration while loading Next config before serving requests", () => {
  process.env.CANONICAL_HOST = "999.1"
  jest.isolateModules(() => {
    jest.doMock("../../../../check-env-variables", () => () => undefined)
    expect(() => jest.requireActual("../../../../next.config")).toThrow("CANONICAL_HOST")
  })
})


it.each(["GET", "HEAD"])("redirects bare and country-prefixed collections to their final page for %s", async (method) => {
  for (const path of ["/collections/example", "/us/collections/example", "/collections/example/", "/us/collections/example/"]) {
    for (const canonical of [undefined, "shop.example.com"]) {
      if (canonical) process.env.CANONICAL_HOST = canonical
      else delete process.env.CANONICAL_HOST
      const response = await middleware(new NextRequest(`http://localhost:12051${path}?utm_source=test`, { method, headers: { host: "old.example.com" } }))
      let final = response
      if (!canonical) {
        expect(response.headers.get("location")).toBeNull()
        expect(response.headers.get("x-middleware-rewrite")).toBe("http://localhost:12051/api/old-site-redirect")
        const { GET, HEAD } = await import("../../../app/api/old-site-redirect/route")
        final = (method === "HEAD" ? HEAD : GET)(new NextRequest("http://localhost:12051/api/old-site-redirect", {
          method, headers: {
            "x-rf-old-site-path": response.headers.get("x-middleware-request-x-rf-old-site-path")!,
            "x-rf-old-site-country": response.headers.get("x-middleware-request-x-rf-old-site-country")!,
          },
        }))
      }
      expect(final.status).toBe(301)
      expect(final.headers.get("location")).toBe(`${canonical ? "https://shop.example.com" : ""}/us/store?utm_source=test`)
    }
  }
})


it.each(["GET", "HEAD"])("runs same-host collection %s through the middleware adapter without a relative URL error", async (method) => {
  const { adapter } = await import("next/dist/server/web/adapter")
  const result = await adapter({
    page: "/middleware",
    request: { url: "http://localhost:12051/us/collections/example", method, headers: { host: "evil.example.com" }, nextConfig: { skipMiddlewareUrlNormalize: true } } as never,
    handler: middleware,
  })
  expect(result.response.headers.get("x-middleware-rewrite")).toBe("http://localhost:12051/api/old-site-redirect")
  expect(result.response.headers.get("x-middleware-request-x-rf-old-site-country")).toBeNull()
})


it.each(["GET", "HEAD"])("redirects every dotted collection form in one permanent hop for %s", async (method) => {
  for (const handle of ["example.v2", "example%2ev2", "example%2Ev2", "example.svg", "%65xample.v2"]) {
    for (const prefix of ["/collections/", "/us/collections/", "/US/collections/", "/usa/collections/", "/123/collections/", "/us-west/collections/", "/u.s.a/collections/", "/usa%2Fwest/collections/", "/usa%5Cwest/collections/"]) {
      for (const suffix of ["", "/"]) {
        for (const canonical of [undefined, "shop.example.com"]) {
          if (canonical) process.env.CANONICAL_HOST = canonical
          else delete process.env.CANONICAL_HOST
          const response = await middleware(new NextRequest(`https://old.example.com${prefix}${handle}${suffix}?utm_source=test&sort=price`, { method }))
          let final = response
          if (!canonical) {
            expect(response.headers.get("x-middleware-rewrite")).toBe("https://old.example.com/api/old-site-redirect")
            const { GET, HEAD } = await import("../../../app/api/old-site-redirect/route")
            final = (method === "HEAD" ? HEAD : GET)(new NextRequest("https://old.example.com/api/old-site-redirect", {
              method, headers: {
                "x-rf-old-site-path": response.headers.get("x-middleware-request-x-rf-old-site-path")!,
                "x-rf-old-site-country": response.headers.get("x-middleware-request-x-rf-old-site-country")!,
              },
            }))
          }
          expect(final.status).toBe(301)
          expect(final.headers.get("location")).toBe(`${canonical ? "https://shop.example.com" : ""}/us/store?utm_source=test`)
        }
      }
    }
  }
})

it.each(["/assets/collections/example.v2", "/api/collections/example.v2", "/us/account/collections/example.v2", "/us/collections/example.v2/nested.svg", "/us%2Faccount/collections/example%2Fv2.svg", "/api/collections/example%2Fv2.svg", "/us/collections/example%2Fv2/nested.svg", "/usa/account/collections/example.v2", "/123/checkout/collections/example%2Fv2.svg", "/us-west/search/collections/example.v2", "/api/collections/example", "/account/collections/example", "/search/collections/example%2Fv2"])("preserves exclusions around dotted collection path %s", async (path) => {
  process.env.CANONICAL_HOST = "shop.example.com"
  for (const method of ["GET", "HEAD"]) {
    const response = await middleware(new NextRequest(`https://old.example.com${path}`, { method }))
    expect(response.headers.get("x-middleware-next")).toBe("1")
    expect(response.headers.get("location")).toBeNull()
    expect(response.headers.get("x-middleware-rewrite")).toBeNull()
    expect(global.fetch).not.toHaveBeenCalled()
  }
})

it.each(["POST", "OPTIONS"])("preserves the method guard for dotted collection %s", async (method) => {
  process.env.CANONICAL_HOST = "shop.example.com"
  for (const handle of ["example.v2", "example%2Ev2", "example%2Fv2", "example%2Fv2.svg"]) {
    for (const prefix of ["us", "usa", "123", "us-west"]) {
      const response = await middleware(new NextRequest(`https://old.example.com/${prefix}/collections/${handle}`, { method, headers: { "next-action": "4f" } }))
      expect(response.headers.get("x-middleware-next")).toBe("1")
      expect(response.headers.get("location")).toBeNull()
      expect(global.fetch).not.toHaveBeenCalled()
    }
  }
})

it.each(["GET", "HEAD"])("redirects encoded-separator collection handles in one permanent hop for %s", async (method) => {
  for (const handle of ["example%2Fv2", "example%2fv2.svg", "example%2Fv2%2Esvg", "%2Fexample", "example%2F", "example%2Fv2%2Fv3.svg", "example%5Cv2.svg", "example%252Fv2.svg"]) {
    for (const prefix of ["/collections/", "/us/collections/", "/US/collections/", "/us/%63ollections/", "/usa/collections/", "/123/collections/", "/us-west/collections/", "/u.s.a/collections/", "/usa%2Fwest/collections/", "/usa%5Cwest/collections/", "/usa/%63ollections/", "/%75sa/collections/"]) {
      for (const suffix of ["", "/"]) {
        for (const canonical of [undefined, "shop.example.com"]) {
          if (canonical) process.env.CANONICAL_HOST = canonical
          else delete process.env.CANONICAL_HOST
          const response = await middleware(new NextRequest(`https://old.example.com${prefix}${handle}${suffix}?utm_source=test&sort=price`, { method }))
          let final = response
          if (!canonical) {
            expect(response.headers.get("x-middleware-rewrite")).toBe("https://old.example.com/api/old-site-redirect")
            const { GET, HEAD } = await import("../../../app/api/old-site-redirect/route")
            final = (method === "HEAD" ? HEAD : GET)(new NextRequest("https://old.example.com/api/old-site-redirect", {
              method, headers: {
                "x-rf-old-site-path": response.headers.get("x-middleware-request-x-rf-old-site-path")!,
                "x-rf-old-site-country": response.headers.get("x-middleware-request-x-rf-old-site-country")!,
              },
            }))
          }
          expect(final.status).toBe(301)
          expect(final.headers.get("location")).toBe(`${canonical ? "https://shop.example.com" : ""}/us/store?utm_source=test`)
        }
      }
    }
  }
})


it.each(privateSegments)("passes private %s after encoded-separator country parameters through without region lookup", async (section) => {
  for (const country of ["usa%2Fwest", "usa%2fwest", "usa%5Cwest", "usa%5cwest", "usa%2Fwest%5Cnorth", "%2Fusa%2Fwest", "123%2Fwest", "us-west%5Cnorth"]) {
    for (const route of [section, section.toUpperCase(), `%${section.charCodeAt(0).toString(16)}${section.slice(1)}`]) {
      for (const suffix of ["", "/", "/nested", "%2Fnested", "%5Cnested"]) {
        for (const method of ["GET", "HEAD"]) {
          for (const canonical of [undefined, "shop.example.com"]) {
            if (canonical) process.env.CANONICAL_HOST = canonical
            else delete process.env.CANONICAL_HOST
            for (const host of ["old.example.com", "shop.example.com"]) {
              const response = await middleware(new NextRequest(`https://${host}/${country}/${route}${suffix}?q=private-text`, { method }))
              expect(response.headers.get("x-middleware-next")).toBe("1")
              expect(response.headers.get("location")).toBeNull()
              expect(response.headers.get("x-middleware-rewrite")).toBeNull()
              expect(response.cookies.getAll()).toEqual([])
              expect(global.fetch).not.toHaveBeenCalled()
            }
          }
        }
      }
    }
  }
})
