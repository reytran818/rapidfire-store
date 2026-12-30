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

it("a shop settings change expires its own tag and leaves the catalog alone", async () => {
  const response = await POST(request({ shopSettings: ["contact", "order_minimum"] }))
  expect(response.status).toBe(200)
  expect(jest.mocked(revalidateTag).mock.calls.map(([tag]) => tag)).toEqual(["shop-settings"])
  expect(jest.mocked(revalidatePath).mock.calls.map(([path]) => path)).not.toContain("/sitemap.xml")
})
