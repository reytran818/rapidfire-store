import { flyToBag } from "../fly-to-bag"

jest.mock("../tokens", () => ({ dur: () => 1, ease: () => "linear", prefersReducedMotion: () => false }))

it("keeps small source pixels at natural size throughout the bag animation", async () => {
  const target = { getBoundingClientRect: () => ({ width: 44, height: 44, left: 200, top: 200 }) }
  const image = { style: {}, setAttribute: jest.fn(), animate: jest.fn(() => ({ finished: Promise.resolve() })), remove: jest.fn() }
  const oldDocument = global.document
  const oldStyle = global.getComputedStyle
  Object.assign(global, {
    document: { querySelectorAll: () => [target], createElement: () => image, body: { appendChild: jest.fn() } },
    getComputedStyle: () => ({ visibility: "visible" }),
  })
  try {
    await flyToBag({ getBoundingClientRect: () => ({ width: 120, height: 120, left: 0, top: 0 }) } as Element, "/small.png")
    expect(image.style).toMatchObject({ objectFit: "scale-down" })
    expect(image.remove).toHaveBeenCalled()
  } finally {
    Object.assign(global, { document: oldDocument, getComputedStyle: oldStyle })
  }
})
