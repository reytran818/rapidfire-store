import { NextRequest } from "next/server"

// Round-9 audit, catalog finding 2: with NEXT_PUBLIC_DEFAULT_REGION unset and the backend down, the region map is empty
// for its back-off. The middleware's default then decides the country; it must be "us" like the rest of the storefront
// (lib/seo/site.ts), never the starter's "dk", which sent every /us/... page to /dk/us/... (a not-found page).
process.env.NEXT_PUBLIC_MEDUSA_BACKEND_URL = "http://127.0.0.1:12050"
process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY = "test-key"
delete process.env.NEXT_PUBLIC_DEFAULT_REGION
jest.mock("next/dist/server/app-render/async-local-storage", () => {
  Object.assign(globalThis, { AsyncLocalStorage: jest.requireActual("node:async_hooks").AsyncLocalStorage })
  return jest.requireActual("next/dist/server/app-render/async-local-storage")
})

const originalFetch = global.fetch
afterEach(() => {
  global.fetch = originalFetch
})

it.each(["/us/products/example", "/us/store", "/us"])("serves %s in place when the region lookup fails", async (path) => {
  global.fetch = jest.fn(async () => {
    throw new Error("Backend is offline")
  })
  await jest.isolateModulesAsync(async () => {
    const { middleware } = await import("../../../middleware")
    const response = await middleware(new NextRequest(`http://localhost:12051${path}`))
    expect(response.headers.get("x-middleware-rewrite")).toBeNull()
    expect(response.headers.get("location")).toBeNull()
    expect(response.headers.get("x-middleware-next")).toBe("1")
  })
})

it("sends a country-less address to /us when the region lookup fails", async () => {
  global.fetch = jest.fn(async () => {
    throw new Error("Backend is offline")
  })
  await jest.isolateModulesAsync(async () => {
    const { middleware } = await import("../../../middleware")
    const response = await middleware(new NextRequest("http://localhost:12051/products/example"))
    expect(response.headers.get("x-middleware-request-x-rf-old-site-country")).toBe("us")
  })
})
