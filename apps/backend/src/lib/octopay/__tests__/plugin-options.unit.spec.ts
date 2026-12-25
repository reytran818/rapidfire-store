// The server's settings file, loaded as the server loads it. Not through a developer's own .env: the answer must be the same everywhere.
jest.mock("@medusajs/framework/utils", () => ({ ...jest.requireActual("@medusajs/framework/utils"), loadEnv: () => undefined }))

it("with its key set the plugin gets only the card checkout options and no feature option", () => {
  const key = process.env.OCTOPAY_API_KEY
  process.env.OCTOPAY_API_KEY = "key_of_this_test"
  try {
    const { plugins } = require("../../../../medusa-config") as { plugins: Array<{ resolve?: string; options: Record<string, unknown> }> }
    const plugin = plugins.find(({ resolve }) => resolve === "@octopay/medusa")!
    // Any other option switches something on: forwarding, sub-stores and order copies, stock holds, Link Shield, the store
    // shield, private brands, pairing, guided purchase, or lets staff manage those features. None may be passed until the owner
    // decides. `orderActionLockKeys` is wanted before cards go on, in its own reviewed change (DECISIONS.md), never by an update.
    expect(Object.keys(plugin.options)).toEqual(["mode", "apiKey", "merchantId", "storefront", "backendUrl", "cartOrigin", "apiOrigin", "hostedOrigin"])
    expect(Object.keys(plugin.options.storefront as object)).toEqual(["origin", "returnPath"])
  } finally {
    if (key === undefined) delete process.env.OCTOPAY_API_KEY
    else process.env.OCTOPAY_API_KEY = key
  }
})
