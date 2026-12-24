import { decideDeliveryGuard } from "../guard"

describe("delivery guard payment integrity", () => {
  it("is dormant without settings or a recorded window", () => {
    expect(decideDeliveryGuard(false, "closed", false, false)).toEqual({
      refuse: null,
      alert: false,
    })
  })
  it("refuses before money moves", () => {
    expect(decideDeliveryGuard(true, "full", false, false).refuse).toBe("full")
  })
  it("allows a paid snapshot after closure and alerts staff", () => {
    expect(decideDeliveryGuard(true, "closed", true, true)).toEqual({
      refuse: null,
      alert: true,
    })
  })
  it("never accepts a paid hold without a server-recorded payment binding", () => {
    expect(decideDeliveryGuard(true, null, true, false).refuse).toMatch(
      /recorded/,
    )
  })
})

import { assertDeliveryWindow } from "../guard"

describe("delivery guard wiring", () => {
  const cart = {
    id: "cart_a",
    shipping_address: { postal_code: "90001" },
    payment_collection: {
      id: "paycol_a",
      payment_sessions: [{ status: "authorized" }],
    },
  }
  it("reads the server cart and actual payment state rather than buyer metadata", async () => {
    const mutate = jest.fn(async () => null)
    const services = {
      delivery: { mutate },
      query: { graph: jest.fn(async () => ({ data: [cart] })) },
    }
    await assertDeliveryWindow(
      { resolve: (key) => services[key as keyof typeof services] },
      "cart_a",
    )
    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        cart_id: "cart_a",
        zip: "90001",
        collection_id: "paycol_a",
        money_moved: true,
        action: "validate",
      }),
    )
  })
  it("propagates a refusal from the transactional guard", async () => {
    const services = {
      delivery: {
        mutate: async () => {
          throw new Error("Choose a window")
        },
      },
      query: {
        graph: async () => ({
          data: [
            {
              ...cart,
              payment_collection: { id: "paycol_a", payment_sessions: [] },
            },
          ],
        }),
      },
    }
    await expect(
      assertDeliveryWindow(
        { resolve: (key) => services[key as keyof typeof services] },
        "cart_a",
      ),
    ).rejects.toThrow("Choose a window")
  })
  it("rejects a missing cart rather than silently bypassing validation", async () => {
    await expect(
      assertDeliveryWindow(
        { resolve: () => ({ graph: async () => ({ data: [] }) }) },
        "cart_missing",
      ),
    ).rejects.toThrow("Cart not found")
  })
})

it("does not refuse a paid cart when staff logging fails after a durable flag", async () => {
  const services = {
    delivery: { mutate: async () => ({ needs_attention: true }) },
    query: {
      graph: async () => ({
        data: [
          {
            id: "cart_a",
            shipping_address: { postal_code: "90001" },
            payment_collection: {
              id: "paycol_a",
              payment_sessions: [{ status: "captured" }],
            },
          },
        ],
      }),
    },
    logger: {
      warn: () => {
        throw new Error("Logging unavailable")
      },
    },
  }
  await expect(
    assertDeliveryWindow(
      { resolve: (key) => services[key as keyof typeof services] },
      "cart_a",
    ),
  ).resolves.toBeUndefined()
})

it.each(["authorized", "captured", "crypto"])(
  "passes trusted attempt timestamps for %s compatibility",
  async (state) => {
    const mutate = jest.fn(async () => null)
    const session =
      state === "crypto"
        ? {
            status: "pending",
            provider_id: "pp_crypto_default",
            data: { pending_tx: "hash" },
          }
        : { status: state }
    const services = {
      delivery: { mutate },
      query: {
        graph: async () => ({
          data: [
            {
              id: "cart_a",
              metadata: { payment_started_at: "1990-01-01" },
              payment_collection: {
                id: "paycol_a",
                payment_sessions: [
                  { ...session, created_at: "2026-03-01T12:00:00Z" },
                  { ...session, created_at: "2026-03-02T12:00:00Z" },
                ],
              },
            },
          ],
        }),
      },
    }
    await assertDeliveryWindow({ resolve: (key) => services[key] }, "cart_a")
    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        payment_started_at: "2026-03-02T12:00:00.000Z",
      }),
    )
  },
)

it("never substitutes collection age or buyer metadata for a missing attempt timestamp", async () => {
  const mutate = jest.fn(async () => null)
  const services = {
    delivery: { mutate },
    query: {
      graph: async () => ({
        data: [
          {
            id: "cart_a",
            metadata: { payment_started_at: "1990-01-01" },
            payment_collection: {
              id: "paycol_a",
              created_at: "1990-01-01",
              payment_sessions: [
                { status: "captured", created_at: "2026-03-01" },
                { status: "authorized" },
              ],
            },
          },
        ],
      }),
    },
  }
  await assertDeliveryWindow({ resolve: (key) => services[key] }, "cart_a")
  expect(mutate).toHaveBeenCalledWith(
    expect.objectContaining({ payment_started_at: null }),
  )
})
