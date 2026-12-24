import { createMedusaContainer, Modules } from "@medusajs/framework/utils"
import { AgeVerificationSchema } from "../validators"
import { POST } from "../route"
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
  body: { date_of_birth: string; attested: boolean }
) {
  const req: any = { scope, params: { id: cartId }, validatedBody: body }
  let payload: any
  const res: any = { json: (value: unknown) => (payload = value) }
  await POST(req, res)
  return payload
}

function yearsAgo(years: number, offsetDays = 0): string {
  const d = new Date()
  d.setUTCFullYear(d.getUTCFullYear() - years)
  d.setUTCDate(d.getUTCDate() + offsetDays)
  return d.toISOString().slice(0, 10)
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

    const body = await call(scopeWith(cartModule), "cart_a", {
      date_of_birth: yearsAgo(30),
      attested: true,
    })

    const stored = carts.cart_a.metadata as any
    expect(stored.note).toBe("kept")
    expect(stored.age_verification).toEqual(body.age_verification)
    expect(stored.age_verification).toMatchObject({
      dob: yearsAgo(30),
      cart_id: "cart_a",
    })
    expect(stored.age_verification.sig).toMatch(/^[0-9a-f]{64}$/)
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
    await call(scopeWith(fakeCartModule(carts)), "cart_a", {
      date_of_birth: yearsAgo(40),
      attested: true,
    })
    expect(() =>
      validateCartForCompletion({ id: "cart_a", metadata: carts.cart_a.metadata })
    ).not.toThrow()
  })

  it("refuses and stores nothing for someone under 21", async () => {
    const carts = { cart_a: { id: "cart_a", metadata: {} } }
    const cartModule = fakeCartModule(carts)
    await expect(
      call(scopeWith(cartModule), "cart_a", {
        date_of_birth: yearsAgo(20),
        attested: true,
      })
    ).rejects.toMatchObject({
      message: "You must be 21 or older to buy",
    })
    expect(cartModule.updateCarts).not.toHaveBeenCalled()
  })

  it("refuses a completed cart", async () => {
    const carts = {
      cart_a: { id: "cart_a", metadata: {}, completed_at: new Date() },
    }
    await expect(
      call(scopeWith(fakeCartModule(carts)), "cart_a", {
        date_of_birth: yearsAgo(30),
        attested: true,
      })
    ).rejects.toMatchObject({ message: "Cart is already completed" })
  })

  it("refuses an unknown cart", async () => {
    await expect(
      call(scopeWith(fakeCartModule({})), "cart_missing", {
        date_of_birth: yearsAgo(30),
        attested: true,
      })
    ).rejects.toMatchObject({ message: expect.stringContaining("not found") })
  })
})

describe("AgeVerificationSchema", () => {
  it("requires YYYY-MM-DD and attested=true", () => {
    expect(
      AgeVerificationSchema.safeParse({ date_of_birth: "1990-05-17", attested: true })
        .success
    ).toBe(true)
    expect(
      AgeVerificationSchema.safeParse({ date_of_birth: "05/17/1990", attested: true })
        .success
    ).toBe(false)
    expect(
      AgeVerificationSchema.safeParse({ date_of_birth: "1990-05-17", attested: false })
        .success
    ).toBe(false)
  })
})
