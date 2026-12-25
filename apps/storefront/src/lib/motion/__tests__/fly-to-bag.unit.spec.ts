import { flyToBag } from "../fly-to-bag"

jest.mock("../tokens", () => ({ dur: () => 1, ease: () => "linear", prefersReducedMotion: () => false }))

it.each([
  ["the photo on screen, which is loaded already", { currentSrc: "/_next/image?small" }, "/_next/image?small"],
  ["the original when none is on screen", null, "/original.png"],
])("shows %s, and keeps small source pixels at natural size", async (_name, shown, expected) => {
  const target = { getBoundingClientRect: () => ({ width: 44, height: 44, left: 200, top: 200 }) }
  const image = { src: "", style: {}, setAttribute: jest.fn(), animate: jest.fn(() => ({ finished: Promise.resolve() })), remove: jest.fn() }
  const oldDocument = global.document
  const oldStyle = global.getComputedStyle
  Object.assign(global, {
    document: { querySelectorAll: () => [target], createElement: () => image, body: { appendChild: jest.fn() } },
    getComputedStyle: () => ({ visibility: "visible" }),
  })
  try {
    await flyToBag({ getBoundingClientRect: () => ({ width: 120, height: 120, left: 0, top: 0 }), querySelector: () => shown } as unknown as Element, "/original.png")
    expect(image.src).toBe(expected)
    expect(image.style).toMatchObject({ objectFit: "scale-down" })
    expect(image.remove).toHaveBeenCalled()
  } finally {
    Object.assign(global, { document: oldDocument, getComputedStyle: oldStyle })
  }
})
