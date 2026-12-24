import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { assertCartLinesStillSold, unavailableLines } from "../cart-line-availability"

// Invented data only.
type World = {
  items?: Array<{ id: string; product_id: string; product_title?: string; variant_id?: string; variant?: { id: string; deleted_at?: Date | null } | null }>
  products?: Array<{ id: string; status: string; sales_channels: Array<{ id: string }> }>
  failCart?: boolean
  failProducts?: boolean
  completedAt?: Date | null
  sessions?: unknown[]
}

const item = (id: string, product_id: string, product_title = "Blue Dream") => ({ id, product_id, product_title })
const product = (id: string, status = "published", channels = ["sc_1"]) => ({ id, status, sales_channels: channels.map((c) => ({ id: c })) })

function fakeContainer(world: World) {
  const warnings: string[] = []
  const emitted: Array<{ name: string; data: Record<string, unknown> }> = []
  const reads: string[] = []
  const services: Record<string, unknown> = {
    [ContainerRegistrationKeys.LOGGER]: { warn: (m: string) => warnings.push(m) },
    [Modules.EVENT_BUS]: { emit: async (e: { name: string; data: Record<string, unknown> }) => void emitted.push(e) },
    [Modules.CACHE]: { get: async () => undefined, set: async () => undefined },
    [Modules.NOTIFICATION]: { listNotifications: async () => [] },
    [ContainerRegistrationKeys.QUERY]: {
      graph: async ({ entity }: { entity: string }) => {
        reads.push(entity)
        if (entity === "cart") {
          if (world.failCart) throw new Error("connection reset")
          return {
            data: [
              {
                id: "cart_1",
                sales_channel_id: "sc_1",
                completed_at: world.completedAt ?? null,
                items: world.items ?? [item("li_1", "prod_1")],
                payment_collection: { payment_sessions: world.sessions ?? [] },
              },
            ],
          }
        }
        if (entity === "product") {
          if (world.failProducts) throw new Error("product read failed")
          return { data: world.products ?? [product("prod_1")] }
        }
        return { data: [] }
      },
    },
  }
  return { container: { resolve: (key: string) => services[key] } as never, warnings, emitted, reads }
}

const noPayment = { id: "cart_1", payment_collection: { payment_sessions: [] } }
const authorized = { id: "cart_1", payment_collection: { payment_sessions: [{ provider_id: "pp_cashapp_default", status: "authorized" }] } }
const phases = ["before-payment", "completion"] as const

describe("unavailableLines (pure)", () => {
  it("flags draft, de-listed and missing products and passes a published, channel-linked one", () => {
    const items = [item("a", "p1", "One"), item("b", "p2", "Two"), item("c", "p3", "Three"), item("d", "p4", "Four")]
    const out = unavailableLines(items, [product("p1", "draft"), product("p2", "published", ["other"]), product("p4")], "sc_1")
    expect(out.map((l) => [l.title, l.reason])).toEqual([
      ["One", "not_published"],
      ["Two", "not_in_channel"],
      ["Three", "missing"],
    ])
  })
})

describe("assertCartLinesStillSold: nothing paid yet", () => {
  it("lets a published, channel-linked line through", async () => {
    for (const phase of phases) {
      await expect(assertCartLinesStillSold(fakeContainer({}).container, noPayment, { phase })).resolves.toBeUndefined()
    }
  })

  it("refuses a draft product with the shopper wording, before payment and at completion", async () => {
    for (const phase of phases) {
      const { container, emitted } = fakeContainer({ products: [product("prod_1", "draft")] })
      await expect(assertCartLinesStillSold(container, noPayment, { phase })).rejects.toThrow(
        "Blue Dream is no longer available. Please remove it from your cart."
      )
      expect(emitted).toEqual([])
    }
  })

  it("refuses a product taken out of the cart's sales channel", async () => {
    for (const phase of phases) {
      await expect(
        assertCartLinesStillSold(fakeContainer({ products: [product("prod_1", "published", ["sc_other"])] }).container, noPayment, { phase })
      ).rejects.toThrow(/no longer available/)
    }
  })

  it("covers bundle lines too (every item is read)", async () => {
    const world: World = { items: [item("li_1", "prod_1"), item("li_2", "prod_2", "Gummies")], products: [product("prod_1"), product("prod_2", "draft")] }
    await expect(assertCartLinesStillSold(fakeContainer(world).container, noPayment, { phase: "completion" })).rejects.toThrow(/Gummies is no longer available/)
  })

  it("a failed read refuses with a retry message (cart read and product read)", async () => {
    for (const world of [{ failCart: true }, { failProducts: true }]) {
      await expect(assertCartLinesStillSold(fakeContainer(world).container, noPayment, { phase: "completion" })).rejects.toThrow(/try again/)
    }
  })

  it("uses no scarcity wording", async () => {
    const error = await assertCartLinesStillSold(fakeContainer({ products: [product("prod_1", "draft")] }).container, noPayment, { phase: "completion" }).catch((e) => e)
    expect(String(error.message)).not.toMatch(/last|only|hurry|left|selling fast/i)
  })
})

describe("assertCartLinesStillSold: money has moved", () => {
  const draft: World = { products: [product("prod_1", "draft")] }

  it("never refuses a paid cart at completion: logs, alerts staff with the new kind and places the order", async () => {
    const { container, emitted, warnings } = fakeContainer(draft)
    await expect(assertCartLinesStillSold(container, authorized, { phase: "completion" })).resolves.toBeUndefined()
    expect(warnings.some((w) => w.startsWith("PAID CART HOLDS AN UNAVAILABLE PRODUCT cart_1"))).toBe(true)
    expect(emitted).toHaveLength(1)
    expect(emitted[0].name).toBe("crypto-payment.staff-action-required")
    expect(emitted[0].data).toMatchObject({ kind: "paid_cart_unavailable_product", cart_id: "cart_1", order_id: null })
  })

  it("does nothing before payment when the caller's sessions already hold money (no read at all)", async () => {
    const { container, reads, emitted } = fakeContainer(draft)
    await expect(assertCartLinesStillSold(container, authorized, { phase: "before-payment" })).resolves.toBeUndefined()
    expect(reads).toEqual([])
    expect(emitted).toEqual([])
  })

  it("a failed read on a paid cart never refuses", async () => {
    const { container, warnings } = fakeContainer({ failProducts: true, sessions: authorized.payment_collection.payment_sessions })
    await expect(assertCartLinesStillSold(container, { id: "cart_1" }, { phase: "completion" })).resolves.toBeUndefined()
    expect(warnings.some((w) => w.includes("order completed unchecked"))).toBe(true)
  })

  it("is quiet for a paid cart whose products are all still sold", async () => {
    const { container, emitted } = fakeContainer({})
    await assertCartLinesStillSold(container, authorized, { phase: "completion" })
    expect(emitted).toEqual([])
  })
})

describe("assertCartLinesStillSold: replay", () => {
  it("returns at once for a completed cart (caller's copy)", async () => {
    const { container, reads } = fakeContainer({ products: [product("prod_1", "draft")] })
    await expect(assertCartLinesStillSold(container, { ...noPayment, completed_at: new Date() }, { phase: "completion" })).resolves.toBeUndefined()
    expect(reads).toEqual([])
  })

  it("returns at once when the fresh read shows the cart completed", async () => {
    const { container, emitted } = fakeContainer({ products: [product("prod_1", "draft")], completedAt: new Date() })
    await expect(assertCartLinesStillSold(container, noPayment, { phase: "completion" })).resolves.toBeUndefined()
    expect(emitted).toEqual([])
  })
})

describe("a deleted size on a line", () => {
  const line = (variant: { id: string; deleted_at?: Date | null } | null) => ({ ...item("li_1", "prod_1"), variant_id: "var_1", variant })

  it("pure: soft-deleted and missing variants are gone, a live one and a line with no variant id are not", () => {
    const products = [product("prod_1")]
    expect(unavailableLines([line({ id: "var_1", deleted_at: new Date() })], products, "sc_1")[0].reason).toBe("variant_missing")
    expect(unavailableLines([line(null)], products, "sc_1")[0].reason).toBe("variant_missing")
    expect(unavailableLines([line({ id: "var_1", deleted_at: null })], products, "sc_1")).toEqual([])
    expect(unavailableLines([item("li_1", "prod_1")], products, "sc_1")).toEqual([])
  })

  it.each(phases)("%s: refuses a cart with a soft-deleted size while nothing is paid", async (phase) => {
    const { container } = fakeContainer({ items: [line({ id: "var_1", deleted_at: new Date() })] })
    await expect(assertCartLinesStillSold(container, noPayment, { phase })).rejects.toThrow(/no longer available/)
  })

  it("never refuses once money has moved: alerts staff instead", async () => {
    const { container, warnings, emitted } = fakeContainer({ items: [line(null)], sessions: authorized.payment_collection.payment_sessions })
    await expect(assertCartLinesStillSold(container, authorized, { phase: "completion" })).resolves.toBeUndefined()
    expect(warnings.join(" ")).toContain("PAID CART HOLDS AN UNAVAILABLE PRODUCT")
    expect(emitted).toHaveLength(1)
  })
})
