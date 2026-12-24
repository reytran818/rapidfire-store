import React from "react"
import ProductPhoto from "@modules/products/components/product-photo"

jest.mock("next/image", () => ({ __esModule: true, default: "img" }))

it.each([undefined, { width: 32, height: 32 }])("caps every shared photo even without dimensions (%p)", (naturalSize) => {
  const node = ProductPhoto({ src: "/small.png", alt: "", naturalSize, className: "object-contain", style: { objectFit: "cover" } })
  const images: React.ReactElement[] = []
  function walk(value: React.ReactNode) {
    if (!React.isValidElement(value)) return
    if (value.type === "img") images.push(value)
    React.Children.forEach((value.props as { children?: React.ReactNode }).children, walk)
  }
  walk(node)
  expect(images).toHaveLength(1)
  expect((images[0].props as { style?: { objectFit?: string } }).style?.objectFit).toBe("scale-down")
})

it("retains responsive image optimization when dimensions are absent", () => {
  const node = ProductPhoto({ src: "/small.png", alt: "" })
  expect((node.props as { unoptimized?: boolean }).unoptimized).not.toBe(true)
})
