import { renderToStaticMarkup } from "react-dom/server"
import Page500, { config as config500 } from "../../../../../pages/500"
import ErrorPage, { config as configError, NO_STORE_ERROR } from "../../../../../pages/_error"

// next/head resolves its own React copy under jest; the head content is not what these tests check.
jest.mock("next/head", () => ({ __esModule: true, default: () => null }))

// Review round 1, finding 1: a cold catalog page whose backend read fails through every attempt is rethrown by Next's
// static renderer (app-page template) to the server's error path, which renders the pages-router /_error and /500
// (base-server renderErrorToResponse; on the hosted preview the platform's error route sends the built /500). Those
// two pages are the shopper's answer, so they must be branded, carry a reload, and never be stored by any cache.

it("renders the branded unavailable page with a plain reload link and no scripts", () => {
  const html = renderToStaticMarkup(<Page500 />)
  expect(html).toContain("Not available right now.")
  expect(html).toContain("Please try again in a moment.")
  expect(html).toMatch(/<a[^>]*href=""[^>]*>Try again<\/a>/)
  expect(html).not.toMatch(/Internal Server Error/i)
  // No client runtime on either page: hydrating them with the pages runtime crashed (React #31, two React copies).
  expect(config500).toEqual({ unstable_runtimeJS: false })
  expect(configError).toEqual({ unstable_runtimeJS: false })
})

function fakeRes(status = 500) {
  const headers: Record<string, string> = { "cache-control": "public, s-maxage=300, stale-while-revalidate=60" }
  return {
    statusCode: status,
    headers,
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = value
    },
  }
}

it("answers a server error with 503 and no-store, replacing the catalog's edge cache header", async () => {
  const res = fakeRes(500)
  const props = await ErrorPage.getInitialProps!({ res, err: new Error("backend down") } as never)
  expect(res.statusCode).toBe(503)
  expect(res.headers["cache-control"]).toBe(NO_STORE_ERROR)
  expect(res.headers["retry-after"]).toBe("30")
  expect(props).toEqual({ statusCode: 503 })
  expect(renderToStaticMarkup(<ErrorPage statusCode={503} />)).toContain("Not available right now.")
})

it("leaves a 4xx status alone but still keeps it out of shared caches", async () => {
  const res = fakeRes(404)
  const props = await ErrorPage.getInitialProps!({ res } as never)
  expect(res.statusCode).toBe(404)
  expect(res.headers["cache-control"]).toBe(NO_STORE_ERROR)
  expect(props).toEqual({ statusCode: 404 })
})
