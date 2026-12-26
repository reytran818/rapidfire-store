import type { HttpTypes } from "@medusajs/types"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import OrderItems from "../index"

jest.mock("@medusajs/icons", () => new Proxy({}, { get: () => () => null }))
jest.mock("@modules/products/components/product-photo/static", () => ({
  __esModule: true,
  default: ({ attributes }: { attributes: { src: string } }) => <span data-photo={attributes.src} />,
  getProductPhotoAttributes: (src: string | null) => (src ? { src } : null),
}))

const line = (id: string, created_at: string, more: object = {}) => ({ id, created_at, quantity: 1, product_title: id, title: id, unit_price: 30, total: 30, original_total: 30, ...more })
const draw = (...items: object[]) => renderToStaticMarkup(<OrderItems cart={{ id: "cart_1", currency_code: "usd", items } as unknown as HttpTypes.StoreCart} />)

it("lists what is bought, the newest first, with its amount and price", () => {
  const items = [line("Old", "2026-12-24"), line("New", "2026-12-25", { quantity: 3, total: 90, original_total: 90 })]
  const html = draw(...items)
  expect(html.indexOf("New")).toBeLessThan(html.indexOf("Old"))
  expect(html).toContain("Quantity: 3")
  expect(html).toContain("$90.00")
  // Read only: the cart is where it changes, and the order of the cart itself is left alone.
  expect(html).not.toMatch(/<(button|select|input|a)\b/)
  expect(items.map(({ id }) => id)).toEqual(["Old", "New"])
})

it("shows the picture of the line, else the first one of the product, and none for a line without any", () => {
  const pictures = (html: string) => Array.from(html.matchAll(/data-photo="([^"]+)"/g), ([, src]) => src)
  const product = { images: [{ url: "/product.png" }] }
  expect(pictures(draw(line("a", "2026-12-25", { thumbnail: "/line.png", variant: { product } }), line("b", "2026-12-24", { variant: { product } }), line("c", "2026-12-23")))).toEqual(["/line.png", "/product.png"])
})

it("names the deal a line belongs to", () => {
  const bundle = { instance_id: "b1", deal_id: "deal_1", deal_title: "Build Your Own Oz" }
  expect(draw(line("Blue Dream", "2026-12-25", { metadata: { bundle } }))).toContain("Build Your Own Oz")
})

it("is an empty list for a cart without items", () => {
  expect(renderToStaticMarkup(<OrderItems cart={{ id: "cart_1", currency_code: "usd" } as HttpTypes.StoreCart} />)).toMatch(/^<ul[^>]*><\/ul>$/)
})
