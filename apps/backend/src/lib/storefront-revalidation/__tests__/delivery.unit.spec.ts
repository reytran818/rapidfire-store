import { deliverCatalogChange } from "../deliver"

const query = { graph: jest.fn(async () => ({ data: [{ id: "prod_a", handle: "alpha" }] })) }
const events = [{ name: "product.updated", id: "prod_a" }]
const credential = "test-secret-with-at-least-thirty-two-characters"
const originalFetch = global.fetch
beforeEach(() => { global.fetch = jest.fn() })
afterEach(() => { global.fetch = originalFetch })

it("posts bounded catalog references with a deadline and verifies the acknowledgement", async () => {
  jest.mocked(fetch).mockResolvedValue(Response.json({ revalidated: true }))
  await deliverCatalogChange(query, events, "https://example.com/api/revalidate", credential)
  expect(fetch).toHaveBeenCalledWith(new URL("https://example.com/api/revalidate"), expect.objectContaining({
    method: "POST", redirect: "error", signal: expect.any(AbortSignal),
    headers: { "content-type": "application/json", "x-revalidate-secret": credential },
  }))
})

it("rejects unsafe targets and unsuccessful deliveries for durable retries", async () => {
  await expect(deliverCatalogChange(query, events, "https://example.com/account", credential)).rejects.toThrow("Invalid revalidation URL")
  expect(fetch).not.toHaveBeenCalled()
  for (const response of [Response.json({}, { status: 429 }), Response.json({ revalidated: false })]) {
    jest.mocked(fetch).mockResolvedValue(response)
    await expect(deliverCatalogChange(query, events, "https://example.com/api/revalidate", credential)).rejects.toThrow()
  }
})
