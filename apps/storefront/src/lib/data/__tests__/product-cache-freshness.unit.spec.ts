import { loadProduct, peekProduct } from "../product-cache"

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
const response = (id: string) =>
  ({
    ok: true,
    status: 200,
    headers: new Headers(),
    json: async () => ({ product: { id } }),
  }) as Response

it.each([
  "older success after failure",
  "older failure after success",
  "older success after success",
])("keeps the product cache current: %s", async (kind) => {
  const now = jest.spyOn(Date, "now").mockReturnValue(0)
  const original = global.fetch
  const old = deferred<Response>()
  const next = deferred<Response>()
  global.fetch = jest
    .fn()
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(next.promise)
  const handle = kind.replaceAll(" ", "-")
  try {
    const first = loadProduct(handle, "us", { network: true })
    const second = loadProduct(handle, "us", { network: true })
    if (kind.endsWith("failure")) {
      next.reject(new Error("lost response"))
      await expect(second).rejects.toThrow("lost response")
    } else {
      next.resolve(response("new"))
      await second
    }
    if (kind.includes("older failure")) {
      old.reject(new Error("obsolete failure"))
      await expect(first).rejects.toThrow("obsolete failure")
    } else {
      old.resolve(response("old"))
      await first
    }
    expect(peekProduct(handle)?.id).toBe(
      kind.endsWith("failure") ? undefined : "new",
    )
  } finally {
    global.fetch = original
    now.mockRestore()
  }
})

it("drops comparisons from a stale device response", async () => {
  const original = global.fetch
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    headers: new Headers({ "x-rf-stale": "1" }),
    json: async () => ({ product: { id: "p", comparisons: { a: "old saving" } } }),
  })
  try {
    expect(await loadProduct("stale-selection", "us")).toEqual({ product: { id: "p" }, stale: true })
  } finally {
    global.fetch = original
  }
})
