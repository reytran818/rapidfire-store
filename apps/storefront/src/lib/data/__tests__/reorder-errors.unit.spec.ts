import { reorder } from "../recommendations"

jest.mock("@lib/util/backend-url", () => ({ getRuntimeBackendUrl: () => "http://127.0.0.1:12120" }))

const originalFetch = global.fetch
afterEach(() => { global.fetch = originalFetch })

it.each([500, 502, 503, 599])("reorder hides a raw message at status %s", async (status) => {
  global.fetch = jest.fn(async () => new Response(JSON.stringify({ message: "Private upstream detail" }), { status }))
  await expect(reorder({ authorization: "Bearer test" }, { orderId: "order_test" })).resolves.toEqual({ ok: false, status, message: "We couldn’t confirm the change. Check your cart before adding again." })
})

it.each([401, 404, 422])("reorder retains a shopper refusal at status %s", async (status) => {
  global.fetch = jest.fn(async () => new Response(JSON.stringify({ code: "reorder_refused", message: "This order cannot be reordered" }), { status }))
  await expect(reorder({ authorization: "Bearer test" }, { orderId: "order_test" })).resolves.toEqual({ ok: false, status, message: "This order cannot be reordered" })
})

it.each([null, {}, { message: 42 }, { message: "" }])("reorder falls back on an invalid refusal body: %j", async (body) => {
  global.fetch = jest.fn(async () => new Response(JSON.stringify(body), { status: 404 }))
  await expect(reorder({ authorization: "Bearer test" }, { orderId: "order_test" })).resolves.toEqual({ ok: false, status: 404, message: "We couldn’t confirm the change. Check your cart before adding again." })
})

it.each([
  "Your crypto payment is being confirmed; changes are locked.",
  "This order was cancelled before payment and cannot be reordered",
])("reorder shows the backend message for a tagged refusal: %s", async (message) => {
  global.fetch = jest.fn(async () => new Response(JSON.stringify({ code: "reorder_refused", type: "not_allowed", message }), { status: 400 }))
  await expect(reorder({ authorization: "Bearer test" }, { orderId: "order_test" })).resolves.toEqual({ ok: false, status: 400, message })
})

it.each(["", "   ", 42, undefined])("reorder replaces a tagged refusal without a usable message: %j", async (message) => {
  global.fetch = jest.fn(async () => new Response(JSON.stringify({ code: "reorder_refused", type: "not_allowed", message }), { status: 400 }))
  await expect(reorder({ authorization: "Bearer test" }, { orderId: "order_test" })).resolves.toEqual({ ok: false, status: 400, message: "That order can’t be reordered." })
})

it.each([{ type: "invalid_data", message: "cart_id is not valid" }, { message: "No store region is configured" }, { type: "not_allowed", message: "Publishable API key required in the request header: x-publishable-api-key. You can manage your keys in settings in the dashboard." }])("reorder replaces a technical 400: %j", async (body) => {
  global.fetch = jest.fn(async () => new Response(JSON.stringify(body), { status: 400 }))
  await expect(reorder({ authorization: "Bearer test" }, { orderId: "order_test" })).resolves.toEqual({ ok: false, status: 400, message: "That order can’t be reordered." })
})

it("reorder replaces an unreadable 400 body", async () => {
  global.fetch = jest.fn(async () => new Response("<html>", { status: 400 }))
  await expect(reorder({ authorization: "Bearer test" }, { orderId: "order_test" })).resolves.toMatchObject({ status: 400, message: "That order can’t be reordered." })
})

it("uses local copy for a missing order even when the server reports technical details", async () => {
  global.fetch = jest.fn(async () => new Response(JSON.stringify({ message: "private" }), { status: 404 }))
  await expect(reorder({ authorization: "Bearer test" }, { orderId: "order_test" })).resolves.toMatchObject({ message: "Order not found" })
})

it("hides an untagged non-400 refusal too", async () => {
  global.fetch = jest.fn(async () => new Response(JSON.stringify({ message: "private" }), { status: 422 }))
  await expect(reorder({ authorization: "Bearer test" }, { orderId: "order_test" })).resolves.toMatchObject({ message: "We couldn’t confirm the change. Check your cart before adding again." })
})
