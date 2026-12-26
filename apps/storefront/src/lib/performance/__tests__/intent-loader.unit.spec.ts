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

  // A promise would answer after the tap that opens the panel.
  it("answers at once for drawing when the code is here, and like load() before", async () => {
    const loader = createIntentLoader<{ default: string }>(jest.fn().mockResolvedValue({ default: "panel" }))
    expect(loader.draw()).toBe(loader.load())
    await loader.load()
    let drawn: unknown
    const dynamicAsks = loader.draw as typeof loader.load
    void dynamicAsks().then((part) => ({ ...part, converted: true })).then((part) => { drawn = part })
    expect(drawn).toEqual({ default: "panel", converted: true })
    expect(await loader.draw()).toEqual({ default: "panel" })
  })
})
