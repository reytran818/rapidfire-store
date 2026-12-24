import { shareProduct } from "../share"

it("shares only the product link and selected size", async () => {
  const share = jest.fn().mockResolvedValue(undefined)
  await expect(
    shareProduct({
      origin: "https://example.com",
      countryCode: "us",
      handle: "product",
      variantId: "size-1",
      title: "Product",
      navigator: { share },
    }),
  ).resolves.toBe("shared")
  expect(share).toHaveBeenCalledWith({
    title: "Product",
    url: "https://example.com/us/products/product?v_id=size-1",
  })
})

it("copies the same URL when native sharing is unavailable", async () => {
  const writeText = jest.fn().mockResolvedValue(undefined)
  await expect(
    shareProduct({
      origin: "https://example.com",
      countryCode: "us",
      handle: "product",
      title: "Product",
      navigator: { clipboard: { writeText } },
    }),
  ).resolves.toBe("copied")
  expect(writeText).toHaveBeenCalledWith(
    "https://example.com/us/products/product",
  )
})

it("keeps a canceled native share quiet", async () => {
  const share = jest
    .fn()
    .mockRejectedValue(
      Object.assign(new Error("Canceled"), { name: "AbortError" }),
    )
  await expect(
    shareProduct({
      origin: "https://example.com",
      countryCode: "us",
      handle: "product",
      title: "Product",
      navigator: { share },
    }),
  ).resolves.toBe("canceled")
})

it("returns an honest failure when sharing is unavailable or refused", async () => {
  for (const navigator of [
    {},
    {
      clipboard: {
        writeText: jest.fn().mockRejectedValue(new Error("Denied")),
      },
    },
  ]) {
    await expect(
      shareProduct({
        origin: "https://example.com",
        countryCode: "us",
        handle: "product",
        title: "Product",
        navigator,
      }),
    ).resolves.toBe("unavailable")
  }
})
