import { createAgeVerification } from "../../lib/age-verification"

// Capture the handler the hook file registers on completeCartWorkflow.
const validate = jest.fn()
// Reuse the real response class across isolated hook registrations. Reloading
// the entire SDK per age-check fixture adds unrelated orchestration startup.
const mockStepResponse = jest.requireActual("@medusajs/framework/workflows-sdk").StepResponse
jest.mock("@medusajs/framework/workflows-sdk", () => ({ StepResponse: mockStepResponse }))
jest.mock("@medusajs/medusa/core-flows", () => ({
  completeCartWorkflow: { hooks: { validate: (fn: unknown) => validate(fn) } },
}))

const SECRET = "hook-test-secret"
const originalEnv = { ...process.env }

function loadHandler(): (args: { cart: any }, context?: any) => void | Promise<void> {
  validate.mockClear()
  jest.isolateModules(() => {
    require("../hooks/validate-age")
  })
  expect(validate).toHaveBeenCalledTimes(1)
  return validate.mock.calls[0][0]
}

function cart(overrides: Record<string, unknown> = {}) {
  return {
    id: "cart_01",
    metadata: {
      age_verification: createAgeVerification(
        "cart_01",
        "1990-05-17",
        new Date(),
        SECRET
      ),
    },
    payment_collection: { payment_sessions: [{ provider_id: "pp_crypto_default" }] },
    ...overrides,
  }
}

describe("completeCartWorkflow validate hook", () => {
  beforeEach(() => {
    process.env = { ...originalEnv, AGE_VERIFICATION_SECRET: SECRET }
    ;(process.env as Record<string, string | undefined>).NODE_ENV = "test"
  })
  afterAll(() => {
    process.env = originalEnv
  })

  it("registers exactly one handler on completeCartWorkflow.hooks.validate", () => {
    expect(typeof loadHandler()).toBe("function")
  })

  describe("age verification", () => {
    it("lets a cart with a genuine signed 21+ record complete", () => {
      expect(() => loadHandler()({ cart: cart() })).not.toThrow()
    })

    it("refuses a cart without any record", () => {
      expect(() => loadHandler()({ cart: cart({ metadata: {} }) })).toThrow(
        "Age verification required"
      )
    })

    it("refuses an attestation written straight into cart metadata", () => {
      const forged = cart({
        metadata: {
          age_verification: {
            dob: "1990-05-17",
            attested_at: new Date().toISOString(),
          },
        },
      })
      expect(() => loadHandler()({ cart: forged })).toThrow(
        "Age verification required"
      )
    })

    it("refuses a record signed for a different cart", () => {
      const other = cart({
        metadata: {
          age_verification: createAgeVerification(
            "cart_other",
            "1990-05-17",
            new Date(),
            SECRET
          ),
        },
      })
      expect(() => loadHandler()({ cart: other })).toThrow(
        "Age verification required"
      )
    })

    it("refuses a record whose signature does not match the server secret", () => {
      const wrongSecret = cart({
        metadata: {
          age_verification: createAgeVerification(
            "cart_01",
            "1990-05-17",
            new Date(),
            "attacker-secret"
          ),
        },
      })
      expect(() => loadHandler()({ cart: wrongSecret })).toThrow(
        "Age verification required"
      )
    })

    it("refuses a signed record for someone under 21", () => {
      const underage = cart({
        metadata: {
          age_verification: createAgeVerification(
            "cart_01",
            "2012-01-01",
            new Date(),
            SECRET
          ),
        },
      })
      expect(() => loadHandler()({ cart: underage })).toThrow(
        "Age verification required"
      )
    })

    it("falls back to JWT_SECRET when AGE_VERIFICATION_SECRET is unset", () => {
      delete process.env.AGE_VERIFICATION_SECRET
      process.env.JWT_SECRET = "jwt-fallback"
      const signed = cart({
        metadata: {
          age_verification: createAgeVerification(
            "cart_01",
            "1990-05-17",
            new Date(),
            "jwt-fallback"
          ),
        },
      })
      expect(() => loadHandler()({ cart: signed })).not.toThrow()
    })
  })

  describe("system payment provider", () => {
    const withSystemSession = () =>
      cart({
        payment_collection: {
          payment_sessions: [{ provider_id: "pp_system_default" }],
        },
      })

    it("refuses pp_system_default when NODE_ENV=production", () => {
      ;(process.env as Record<string, string | undefined>).NODE_ENV = "production"
      expect(() => loadHandler()({ cart: withSystemSession() })).toThrow(
        "This payment method is not available"
      )
    })

    it("still lets crypto carts complete in production", () => {
      ;(process.env as Record<string, string | undefined>).NODE_ENV = "production"
      expect(() => loadHandler()({ cart: cart() })).not.toThrow()
    })

    it("refuses pp_system_default by default, even in development or on a staging box", () => {
      for (const NODE_ENV of ["development", "test", "staging", undefined]) {
        ;(process.env as Record<string, string | undefined>).NODE_ENV = NODE_ENV
        delete process.env.ALLOW_TEST_PAYMENT_PROVIDER
        expect(() => loadHandler()({ cart: withSystemSession() })).toThrow(
          "This payment method is not available"
        )
      }
    })

    it("allows pp_system_default only with ALLOW_TEST_PAYMENT_PROVIDER=true outside production", () => {
      process.env.ALLOW_TEST_PAYMENT_PROVIDER = "true"
      ;(process.env as Record<string, string | undefined>).NODE_ENV = "development"
      expect(() => loadHandler()({ cart: withSystemSession() })).not.toThrow()
    })

    it("refuses pp_system_default in production even with the flag set", () => {
      process.env.ALLOW_TEST_PAYMENT_PROVIDER = "true"
      ;(process.env as Record<string, string | undefined>).NODE_ENV = "production"
      expect(() => loadHandler()({ cart: withSystemSession() })).toThrow(
        "This payment method is not available"
      )
    })
  })

  describe("Cash App guard", () => {
    it("hands the step's container to the Cash App guard (canceled payment on an authorized session)", async () => {
      const services: Record<string, unknown> = {
        cashAppLedger: { listCashAppPayments: async () => [], updateCashAppPayments: async () => ({}) },
        query: { graph: async () => ({ data: [] }) },
        payment: { listPayments: async () => [{ id: "pay_1", canceled_at: "2026-10-11T00:00:00Z" }] },
        logger: { warn: () => undefined },
      }
      const cashAppCart = cart({
        email: "buyer@example.test",
        payment_collection: {
          payment_sessions: [{ id: "payses_1", provider_id: "pp_cashapp_default", status: "authorized" }],
        },
      })
      const result = loadHandler()({ cart: cashAppCart }, { container: { resolve: (key: string) => services[key] } })
      await expect(result).rejects.toThrow(/Cash App payment was canceled/)
    })
  })
})
