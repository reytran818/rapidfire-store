import { validSecret, createRateLimit, readChange } from "../request"

it("fails closed and compares fixed-size secret digests", () => {
  expect(validSecret("", "")).toBe(false)
  expect(validSecret("a".repeat(32), "a".repeat(32))).toBe(true)
  expect(validSecret("short", "a".repeat(32))).toBe(false)
  expect(validSecret("b".repeat(32), "a".repeat(32))).toBe(false)
})

it("bounds requests and resets the window without storing caller data", () => {
  const allow = createRateLimit(2, 1000)
  expect(allow(0)).toBe(true)
  expect(allow(1)).toBe(true)
  expect(allow(2)).toBe(false)
  expect(allow(1000)).toBe(true)
})

it("bounds streamed bodies even without content-length", async () => {
  const request = new Request("https://example.com/api/revalidate", { method: "POST", body: " ".repeat(65537) })
  await expect(readChange(request)).rejects.toThrow()
})
