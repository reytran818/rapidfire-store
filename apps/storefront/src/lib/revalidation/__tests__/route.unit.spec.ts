jest.mock("next/cache", () => ({ revalidateTag: jest.fn(), revalidatePath: jest.fn() }))
import { revalidateTag, revalidatePath } from "next/cache"
import { POST } from "../../../app/api/revalidate/route"

const secret = "unit-test-secret-with-thirty-two-characters"
const request = (body: unknown, credential = secret) => new Request("https://example.com/api/revalidate", {
  method: "POST",
  headers: credential ? { "x-revalidate-secret": credential } : {},
  body: JSON.stringify(body),
})

beforeEach(() => {
  process.env.REVALIDATE_SECRET = secret
  jest.clearAllMocks()
})
afterEach(() => { delete process.env.REVALIDATE_SECRET })

it("fails closed without a secret and refuses unauthorized requests without purging", async () => {
  delete process.env.REVALIDATE_SECRET
  expect((await POST(request({ all: true }))).status).toBe(503)
  process.env.REVALIDATE_SECRET = secret
  expect((await POST(request({ all: true }, "wrong"))).status).toBe(401)
  expect(revalidateTag).not.toHaveBeenCalled()
})

it("validates before purging and never caches its response", async () => {
  expect((await POST(request({ paths: ["/account"] }))).status).toBe(400)
  expect(revalidateTag).not.toHaveBeenCalled()
  const response = await POST(request({ products: [{ id: "prod_a", handle: "alpha" }] }))
  expect(response.status).toBe(200)
  expect(response.headers.get("cache-control")).toContain("no-store")
  expect(await response.json()).toEqual(expect.objectContaining({ revalidated: true, edgePurged: false }))
  expect(revalidateTag).toHaveBeenCalledWith("product-handle:alpha")
  expect(revalidatePath).toHaveBeenCalledWith("/[countryCode]/products/alpha", "page")
})

it("asks Next only for paths it can expire", async () => {
  expect((await POST(request({ all: true }))).status).toBe(200)
  const paths = jest.mocked(revalidatePath).mock.calls
  expect(paths).toContainEqual(["/[countryCode]/products/[handle]", "page"])
  expect(paths).toContainEqual(["/sitemap.xml", undefined])
  expect(paths.map(([path]) => path)).not.toContain("/api/product-detail/[handle]") // no type fits a route handler: only a warning
})

it("returns a retryable failure if cache invalidation fails", async () => {
  jest.mocked(revalidateTag).mockImplementationOnce(() => { throw new Error("cache failure") })
  expect((await POST(request({ all: true }))).status).toBe(503)
})

it("keeps an unauthorized flood out of the authenticated delivery quota", async () => {
  for (let i = 0; i < 301; i++) await POST(request({ all: true }, ""))
  jest.clearAllMocks()
  const response = await POST(request({ products: [{ id: "prod_a", handle: "alpha" }] }))
  expect(response.status).toBe(200)
  expect(revalidateTag).toHaveBeenCalledWith("product:prod_a")
})

it("limits authenticated bursts without further cache work", async () => {
  for (let i = 0; i < 65; i++) await POST(request({ all: true }))
  jest.clearAllMocks()
  expect((await POST(request({ all: true }))).status).toBe(429)
  expect(revalidateTag).not.toHaveBeenCalled()
})
