import { buildOrderView } from "../order-view"

const view = (variant_title: string) =>
  buildOrderView(
    { currency_code: "usd", items: [{ product_title: "Flower", variant_title, quantity: 1, unit_price: 90, total: 90 }] } as never,
    { storefrontUrl: "https://example.com", backendUrl: "https://api.example.com" } as never
  ).items[0].variant

it("says a whole ounce as '1 oz' in order emails, like the size chips", () => {
  expect(view("1oz")).toBe("1 oz")
  expect(view("Oz")).toBe("1 oz")
  expect(view("2oz")).toBe("2 oz")
  expect(view("0.125oz")).toBe("3.5 g")
})

it("leaves other sizes and names as they are", () => {
  expect(view("3 units")).toBe("3 units")
  expect(view("Default variant")).toBe("Default variant")
})
