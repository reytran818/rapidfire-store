import {
  assertNoSystemPaymentInProduction,
  CRYPTO_PAYMENT_PROVIDER_ID,
  isSystemPaymentProviderAllowed,
  planRegionPaymentProviders,
  SYSTEM_PAYMENT_PROVIDER_ID,
  syncRegionPaymentProviders,
} from "../payment-providers"

const updateRun = jest.fn()
jest.mock("@medusajs/medusa/core-flows", () => ({
  updateRegionsWorkflow: () => ({ run: (args: unknown) => updateRun(args) }),
}))

const SYSTEM = SYSTEM_PAYMENT_PROVIDER_ID
const CRYPTO = CRYPTO_PAYMENT_PROVIDER_ID

function cartWith(...providerIds: string[]) {
  return {
    payment_collection: {
      payment_sessions: providerIds.map((provider_id) => ({ provider_id })),
    },
  }
}

const ALLOW = { ALLOW_TEST_PAYMENT_PROVIDER: "true" }

describe("isSystemPaymentProviderAllowed (default deny)", () => {
  it("denies unless the explicit flag is exactly 'true'", () => {
    for (const NODE_ENV of ["development", "test", "staging", undefined]) {
      expect(isSystemPaymentProviderAllowed({ NODE_ENV })).toBe(false)
    }
    for (const flag of ["", "1", "TRUE", "yes", "false"]) {
      expect(
        isSystemPaymentProviderAllowed({
          NODE_ENV: "development",
          ALLOW_TEST_PAYMENT_PROVIDER: flag,
        })
      ).toBe(false)
    }
  })

  it("allows with the flag outside production", () => {
    for (const NODE_ENV of ["development", "test", "staging", undefined]) {
      expect(isSystemPaymentProviderAllowed({ NODE_ENV, ...ALLOW })).toBe(true)
    }
  })

  it("denies in production even with the flag", () => {
    expect(
      isSystemPaymentProviderAllowed({ NODE_ENV: "production", ...ALLOW })
    ).toBe(false)
  })
})

describe("assertNoSystemPaymentInProduction", () => {
  it("refuses pp_system_default by default", () => {
    expect(() => assertNoSystemPaymentInProduction(cartWith(SYSTEM), {})).toThrow(
      "This payment method is not available"
    )
    expect(() =>
      assertNoSystemPaymentInProduction(cartWith(SYSTEM), { NODE_ENV: "staging" })
    ).toThrow()
  })

  it("refuses it in production even with the flag", () => {
    expect(() =>
      assertNoSystemPaymentInProduction(cartWith(SYSTEM), {
        NODE_ENV: "production",
        ...ALLOW,
      })
    ).toThrow()
  })

  it("refuses it even next to an allowed session", () => {
    expect(() =>
      assertNoSystemPaymentInProduction(cartWith(CRYPTO, SYSTEM), {
        NODE_ENV: "production",
      })
    ).toThrow()
  })

  it("lets carts pay with the crypto provider or have no session yet", () => {
    const env = { NODE_ENV: "production" }
    expect(() =>
      assertNoSystemPaymentInProduction(cartWith(CRYPTO), env)
    ).not.toThrow()
    expect(() => assertNoSystemPaymentInProduction({}, env)).not.toThrow()
    expect(() =>
      assertNoSystemPaymentInProduction({ payment_collection: null }, env)
    ).not.toThrow()
  })

  it("keeps pp_system_default usable only with the explicit local opt-in", () => {
    for (const NODE_ENV of ["development", "test", undefined]) {
      expect(() =>
        assertNoSystemPaymentInProduction(cartWith(SYSTEM), { NODE_ENV, ...ALLOW })
      ).not.toThrow()
    }
  })
})

describe("planRegionPaymentProviders", () => {
  it("removes the system provider by default and adds crypto", () => {
    expect(
      planRegionPaymentProviders({
        current: [SYSTEM],
        allowSystem: false,
        allowCrypto: true,
        ensure: [CRYPTO],
      })
    ).toEqual([CRYPTO])
  })

  it("keeps other providers when the system provider is denied", () => {
    expect(
      planRegionPaymentProviders({
        current: [SYSTEM, "pp_octopay_native", CRYPTO],
        allowSystem: false,
        allowCrypto: true,
        ensure: [CRYPTO],
      })
    ).toEqual(["pp_octopay_native", CRYPTO])
  })

  it("keeps (and restores) the system provider only when allowed", () => {
    expect(
      planRegionPaymentProviders({
        current: [CRYPTO],
        allowSystem: true,
        allowCrypto: true,
        ensure: [CRYPTO],
      })
    ).toEqual([CRYPTO, SYSTEM])
    expect(
      planRegionPaymentProviders({ current: [SYSTEM], allowSystem: true })
    ).toEqual([SYSTEM])
  })

  it("is stable when run again", () => {
    const once = planRegionPaymentProviders({
      current: [SYSTEM],
      allowSystem: false,
      allowCrypto: true,
      ensure: [CRYPTO],
    })
    expect(
      planRegionPaymentProviders({
        current: once,
        allowSystem: false,
        allowCrypto: true,
        ensure: [CRYPTO],
      })
    ).toEqual(once)
  })
})

describe("syncRegionPaymentProviders", () => {
  function containerWith(regionProviders: string[], registered: string[]) {
    const query = {
      graph: jest.fn(async ({ entity }: { entity: string }) => {
        if (entity === "payment_provider") {
          return { data: registered.map((id) => ({ id })) }
        }
        return {
          data: [
            {
              id: "reg_us",
              name: "United States",
              countries: [{ iso_2: "us" }],
              payment_providers: regionProviders.map((id) => ({ id })),
            },
          ],
        }
      }),
    }
    return { resolve: () => query } as any
  }

  beforeEach(() => updateRun.mockReset())

  it("removes pp_system_default from the region by default (no flag)", async () => {
    const result = await syncRegionPaymentProviders(
      containerWith([SYSTEM, CRYPTO], [SYSTEM, CRYPTO]),
      { ensure: [CRYPTO], env: { CRYPTO_PAYMENTS_ENABLED: "true", NODE_ENV: "production" } }
    )
    expect(result).toMatchObject({ changed: true, after: [CRYPTO] })
    expect(updateRun).toHaveBeenCalledWith({
      input: {
        selector: { id: "reg_us" },
        update: { payment_providers: [CRYPTO] },
      },
    })
  })

  it("removes it on a non-production box without the flag (public staging)", async () => {
    const result = await syncRegionPaymentProviders(
      containerWith([SYSTEM, CRYPTO], [SYSTEM, CRYPTO]),
      { ensure: [CRYPTO], env: { CRYPTO_PAYMENTS_ENABLED: "true", NODE_ENV: "staging" } }
    )
    expect(result).toMatchObject({ changed: true, after: [CRYPTO] })
  })

  it("leaves a development region with the system provider unchanged when allowed", async () => {
    const result = await syncRegionPaymentProviders(
      containerWith([SYSTEM, CRYPTO], [SYSTEM, CRYPTO]),
      { ensure: [CRYPTO], env: { CRYPTO_PAYMENTS_ENABLED: "true", NODE_ENV: "development", ...ALLOW } }
    )
    expect(result.changed).toBe(false)
    expect(result.after).toEqual([SYSTEM, CRYPTO])
    expect(updateRun).not.toHaveBeenCalled()
  })

  it("is idempotent in production", async () => {
    const result = await syncRegionPaymentProviders(
      containerWith([CRYPTO], [SYSTEM, CRYPTO]),
      { ensure: [CRYPTO], env: { CRYPTO_PAYMENTS_ENABLED: "true", NODE_ENV: "production" } }
    )
    expect(result.changed).toBe(false)
    expect(updateRun).not.toHaveBeenCalled()
  })

  it("skips and reports providers that are not registered", async () => {
    const result = await syncRegionPaymentProviders(
      containerWith([SYSTEM], [SYSTEM]),
      { ensure: [CRYPTO], env: { CRYPTO_PAYMENTS_ENABLED: "true", NODE_ENV: "production" } }
    )
    expect(result.missing).toEqual([CRYPTO])
    expect(result.after).toEqual([])
    expect(updateRun).toHaveBeenCalledTimes(1)
  })
})

describe("crypto region default deny", () => {
  beforeEach(() => updateRun.mockReset())
  it("removes crypto even when requested in ensure, preserving unrelated providers", () => {
    expect(planRegionPaymentProviders({ current: [SYSTEM, CRYPTO, "pp_cashapp_default"], allowSystem: false, allowCrypto: false, ensure: [CRYPTO] })).toEqual(["pp_cashapp_default"])
  })
  it("does not require a registered crypto provider while off", async () => {
    const container = { resolve: () => ({ graph: async ({ entity }: { entity: string }) => ({ data: entity === "payment_provider" ? [] : [{ id: "us", name: "US", countries: [{ iso_2: "us" }], payment_providers: [] }] }) }) } as any
    expect(await syncRegionPaymentProviders(container, { ensure: [CRYPTO], env: {} })).toMatchObject({ missing: [], changed: false })
  })
  it.each([false, true])("removes from every region only when off (enabled=%s)", async (enabled) => {
    const regions = [
      { id: "us", name: "US", countries: [{ iso_2: "us" }], payment_providers: [{ id: CRYPTO }, { id: "pp_cashapp_default" }] },
      { id: "other", name: "Other", countries: [], payment_providers: [{ id: CRYPTO }, { id: "pp_octopay_native" }] },
    ]
    const container = { resolve: () => ({ graph: async ({ entity }: { entity: string }) => ({ data: entity === "payment_provider" ? [{ id: CRYPTO }] : regions }) }) } as any
    await syncRegionPaymentProviders(container, { ensure: [CRYPTO], env: { CRYPTO_PAYMENTS_ENABLED: enabled ? "true" : "false" } })
    expect(updateRun.mock.calls.map(([args]) => args.input)).toEqual(enabled ? [] : [
      { selector: { id: "us" }, update: { payment_providers: ["pp_cashapp_default"] } },
      { selector: { id: "other" }, update: { payment_providers: ["pp_octopay_native"] } },
    ])
  })
})
