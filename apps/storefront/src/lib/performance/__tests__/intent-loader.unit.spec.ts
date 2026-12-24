import { createIntentLoader } from "../intent-loader"

describe("overlay intent loader", () => {
  it("shares an idle prefetch with intent and the eventual render", async () => {
    const loadedModule = { default: "panel" }
    const importer = jest.fn().mockResolvedValue(loadedModule)
    const loader = createIntentLoader(importer)
    loader.warm()
    const first = loader.load()
    expect(loader.load()).toBe(first)
    expect(await first).toBe(loadedModule)
    expect(importer).toHaveBeenCalledTimes(1)
  })

  it("allows a failed prefetch to retry on intent", async () => {
    const importer = jest.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ default: "panel" })
    const loader = createIntentLoader(importer)
    loader.warm()
    await Promise.resolve()
    await Promise.resolve()
    expect(await loader.load()).toEqual({ default: "panel" })
    expect(importer).toHaveBeenCalledTimes(2)
  })
})
