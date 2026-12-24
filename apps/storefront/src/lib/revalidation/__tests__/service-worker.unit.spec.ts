import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { runInNewContext } from "node:vm"

it("never intercepts or stores revalidation requests, including GET errors", () => {
  const listeners: Record<string, (event: unknown) => void> = {}
  const caches = { open: jest.fn(), match: jest.fn() }
  const fetch = jest.fn()
  runInNewContext(readFileSync(resolve(__dirname, "../../../../public/sw.js"), "utf8"), {
    URL,
    self: { location: { href: "https://example.com/sw.js", origin: "https://example.com" }, addEventListener: (name: string, listener: (event: unknown) => void) => { listeners[name] = listener } },
    caches,
    fetch,
  })
  for (const method of ["GET", "POST"]) {
    const respondWith = jest.fn()
    listeners.fetch({ request: { method, url: "https://example.com/api/revalidate" }, respondWith })
    expect(respondWith).not.toHaveBeenCalled()
  }
  expect(caches.open).not.toHaveBeenCalled()
  expect(fetch).not.toHaveBeenCalled()
})

// Exercise the worker comparison itself with several window clients, not a copy
// of its normalization logic. Cover raw RSC and HTML-escaped Flight props.
it.each([false, true])("broadcasts only commerce changes across tabs (HTML escaping: %s)", async (escaped) => {
  const tabs = Array.from({ length: 3 }, () => ({ postMessage: jest.fn() }))
  const cache = { put: jest.fn(), keys: async () => [], delete: jest.fn() }
  const context = {
    URL, Response,
    self: { location: { href: "https://example.com/sw.js" }, addEventListener: jest.fn(),
      clients: { matchAll: async () => tabs } },
    caches: { open: async () => cache },
  }
  const compare = runInNewContext(`${readFileSync(resolve(__dirname, "../../../../public/sw.js"), "utf8")}\nnotifyIfChanged`, context)
  const page = (version: string, price = 40, stock = 10) => {
    const props = JSON.stringify({ version: `rf-reconcile:${version}`, cards: [{ from_price: price, in_stock: stock > 0 }] })
    return new Response(escaped ? `<script>self.__next_f.push(${JSON.stringify(props)})</script>` : `0:${props}`)
  }
  const first = "11111111-1111-4111-8111-111111111111"
  const second = "22222222-2222-4222-8222-222222222222"
  const report = { clientId: "tab-one", url: "/us" }
  expect(await compare(page(first), page(second), report)).toBeNull()
  expect(cache.put).not.toHaveBeenCalled()
  for (const tab of tabs) expect(tab.postMessage).not.toHaveBeenCalled()
  expect(await compare(page(first), page(second, 27), report)).toBe("/us")
  for (const tab of tabs) expect(tab.postMessage).toHaveBeenCalledTimes(1)
  expect(await compare(page(second, 27), page(first, 27, 0), report)).toBe("/us")
  for (const tab of tabs) expect(tab.postMessage).toHaveBeenCalledTimes(2)
})
