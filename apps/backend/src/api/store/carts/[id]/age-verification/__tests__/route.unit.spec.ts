import { createMedusaContainer, Modules } from "@medusajs/framework/utils"
import { AgeVerificationSchema } from "../validators"
import { POST } from "../route"
import middlewares from "../../../../../middlewares"
import { validateCartForCompletion } from "../../../../../../lib/checkout-validation"

const SECRET = "route-test-secret"
const originalEnv = { ...process.env }

// Workflow failures reject with an error object from another realm, so
// assertions use toMatchObject instead of toThrow.

// Smallest cart module the workflow touches: retrieveCart / updateCarts.
function fakeCartModule(
  carts: Record<string, { id: string; metadata: Record<string, unknown> | null; completed_at?: Date | null }>
) {
  return {
    retrieveCart: jest.fn(async (id: string) => {
      if (!carts[id]) {
        throw new Error(`Cart ${id} not found`)
      }
      return carts[id]
    }),
    updateCarts: jest.fn(async (id: string, data: { metadata: Record<string, unknown> }) => {
      carts[id] = { ...carts[id], metadata: data.metadata }
      return carts[id]
    }),
  }
}

function scopeWith(cartModule: ReturnType<typeof fakeCartModule>) {
  const scope = createMedusaContainer()
  scope.register(Modules.CART, { resolve: () => cartModule })
  return scope
}

async function call(
  scope: ReturnType<typeof scopeWith>,
  cartId: string,
  body: { attested: boolean } = { attested: true }
) {
  const req: any = { scope, params: { id: cartId }, validatedBody: body }
  let payload: any
  const res: any = { json: (value: unknown) => (payload = value) }
  await POST(req, res)
  return payload
}

describe("POST /store/carts/:id/age-verification", () => {
  beforeEach(() => {
    process.env = { ...originalEnv, AGE_VERIFICATION_SECRET: SECRET }
  })
  afterAll(() => {
    process.env = originalEnv
  })

  it("stores an HMAC-signed record bound to the cart, which the hook accepts", async () => {
    const carts = { cart_a: { id: "cart_a", metadata: { note: "kept" } } }
    const cartModule = fakeCartModule(carts)

    const body = await call(scopeWith(cartModule), "cart_a")

    const stored = carts.cart_a.metadata as any
    expect(stored.note).toBe("kept")
    expect(stored.age_verification).toEqual(body.age_verification)
    // The time of the tick, the cart and the signature: no date of birth is kept.
    expect(stored.age_verification).toEqual({
      attested_at: expect.any(String),
      cart_id: "cart_a",
      sig: expect.stringMatching(/^[0-9a-f]{64}$/),
    })
    expect(() =>
      validateCartForCompletion({ id: "cart_a", metadata: stored })
    ).not.toThrow()
    // The same record is useless on another cart.
    expect(() =>
      validateCartForCompletion({ id: "cart_b", metadata: stored })
    ).toThrow("Age verification required")
  })

  it("signs with JWT_SECRET when AGE_VERIFICATION_SECRET is unset", async () => {
    delete process.env.AGE_VERIFICATION_SECRET
    process.env.JWT_SECRET = "jwt-fallback"
    const carts = { cart_a: { id: "cart_a", metadata: null } }
    await call(scopeWith(fakeCartModule(carts)), "cart_a")
    expect(() =>
      validateCartForCompletion({ id: "cart_a", metadata: carts.cart_a.metadata })
    ).not.toThrow()
  })

  it("refuses and stores nothing without the tick", async () => {
    const carts = { cart_a: { id: "cart_a", metadata: {} } }
    const cartModule = fakeCartModule(carts)
    await expect(call(scopeWith(cartModule), "cart_a", { attested: false })).rejects.toMatchObject({
      message: "Age attestation is required",
    })
    expect(cartModule.updateCarts).not.toHaveBeenCalled()
  })

  it("refuses a completed cart", async () => {
    const carts = {
      cart_a: { id: "cart_a", metadata: {}, completed_at: new Date() },
    }
    await expect(call(scopeWith(fakeCartModule(carts)), "cart_a")).rejects.toMatchObject({ message: "Cart is already completed" })
  })

  it("refuses an unknown cart", async () => {
    await expect(call(scopeWith(fakeCartModule({})), "cart_missing")).rejects.toMatchObject({ message: expect.stringContaining("not found") })
  })
})

describe("AgeVerificationSchema", () => {
  it("takes the tick and nothing less", () => {
    expect(AgeVerificationSchema.safeParse({ attested: true }).success).toBe(true)
    for (const attested of [false, "true", "on", 1, undefined]) {
      expect(AgeVerificationSchema.safeParse({ attested }).success).toBe(false)
    }
  })

  it("is what the route is asked with: a date of birth is refused, not only ignored", async () => {
    const entry = middlewares.routes!.find(({ matcher }) => matcher === "/store/carts/:id/age-verification")!
    const answer = async (body: unknown) => {
      const req: any = { body }
      const next = jest.fn()
      await entry.middlewares![0](req, {} as never, next)
      return next.mock.calls[0][0] ?? req.validatedBody
    }
    expect(await answer({ attested: true })).toEqual({ attested: true })
    for (const body of [{}, { attested: false }, { date_of_birth: "1990-01-01" }, { attested: true, date_of_birth: "1990-01-01" }]) {
      expect(await answer(body)).toMatchObject({ type: "invalid_data" })
    }
  })
})
