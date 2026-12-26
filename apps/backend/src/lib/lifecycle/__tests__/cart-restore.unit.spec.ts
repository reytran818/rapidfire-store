import { type RestoreDeps, restoreIntoNewCart, type SourceCart } from "../cart-restore"

// A cart full of the buyer's personal data: none of it may reach the new cart.
const source = (over: Record<string, unknown> = {}): SourceCart & Record<string, unknown> => ({
  id: "cart_orig",
  completed_at: null,
  region_id: "reg_us",
  sales_channel_id: "sc_1",
  customer_id: "cus_guest",
  customer: { has_account: false },
  email: "victim@example.test",
  shipping_address: { first_name: "Vic", address_1: "1 Private St", phone: "+15555550100" },
  metadata: { age_verification: { attested_at: "2026-10-11T20:00:00.000Z", sig: "x" } },
  promotions: [{ code: "SECRET" }],
  items: [
    { variant_id: "variant_a", quantity: 2 },
    { variant_id: "variant_b", quantity: 1 },
  ],
  ...over,
})

function deps(cart: unknown, failVariant?: string) {
  const created: Array<Record<string, unknown>> = []
  const added: Array<[string, Record<string, unknown>]> = []
  const d: RestoreDeps = {
    loadCart: async () => cart as SourceCart | null,
    createCart: async (input) => {
      created.push(input)
      return "cart_new"
    },
    addItem: async (cartId, line) => {
      added.push([cartId, line])
      return line.variant_id !== failVariant
    },
  }
  return { d, created, added }
}

describe("restoreIntoNewCart", () => {
  it("creates a NEW cart with the region, sales channel and line items only", async () => {
    const { d, created, added } = deps(source())
    const out = await restoreIntoNewCart(d, "cart_orig", null)
    expect(out).toEqual({ ok: true, cart_id: "cart_new", source_cart_id: "cart_orig", item_count: 2, skipped: 0 })
    expect(created).toEqual([{ region_id: "reg_us", sales_channel_id: "sc_1" }])
    expect(added).toEqual([
      ["cart_new", { variant_id: "variant_a", quantity: 2 }],
      ["cart_new", { variant_id: "variant_b", quantity: 1 }],
    ])
    // nothing personal went anywhere, and the original cart id is never returned as the cart to use
    const everything = JSON.stringify([created, added])
    for (const secret of ["victim@example.test", "1 Private St", "+1555", "age_verification", "2026-10-11T20:00:00.000Z", "SECRET", "cus_guest"]) {
      expect(everything).not.toContain(secret)
    }
    expect((out as { cart_id: string }).cart_id).not.toBe("cart_orig")
  })

  it("an account's cart is restored only for that signed-in account", async () => {
    const owned = source({ customer_id: "cus_1", customer: { has_account: true } })
    expect(await restoreIntoNewCart(deps(owned).d, "cart_orig", null)).toEqual({ ok: false, reason: "sign_in" })
    expect(await restoreIntoNewCart(deps(owned).d, "cart_orig", "cus_other")).toEqual({ ok: false, reason: "sign_in" })
    expect((await restoreIntoNewCart(deps(owned).d, "cart_orig", "cus_1")).ok).toBe(true)
    // a guest record (Medusa makes one for every checkout email) needs no sign-in
    expect((await restoreIntoNewCart(deps(source()).d, "cart_orig", null)).ok).toBe(true)
  })

  it("refuses unknown, completed and empty carts, and a cart with no region", async () => {
    expect(await restoreIntoNewCart(deps(null).d, "x", null)).toEqual({ ok: false, reason: "invalid" })
    expect(await restoreIntoNewCart(deps(source({ region_id: null })).d, "x", null)).toEqual({ ok: false, reason: "invalid" })
    expect(await restoreIntoNewCart(deps(source({ completed_at: "2026-10-11T00:00:00Z" })).d, "x", null)).toEqual({ ok: false, reason: "completed" })
    expect(await restoreIntoNewCart(deps(source({ items: [] })).d, "x", null)).toEqual({ ok: false, reason: "empty" })
    expect(await restoreIntoNewCart(deps(source({ items: [{ variant_id: "v", quantity: 0 }, { quantity: 3 }] })).d, "x", null)).toEqual({ ok: false, reason: "empty" })
  })

  it("skips lines that cannot be added, and is empty when none can", async () => {
    const part = await restoreIntoNewCart(deps(source(), "variant_b").d, "x", null)
    expect(part).toMatchObject({ ok: true, item_count: 1, skipped: 1 })
    const none = deps(source({ items: [{ variant_id: "variant_b", quantity: 1 }] }), "variant_b")
    expect(await restoreIntoNewCart(none.d, "x", null)).toEqual({ ok: false, reason: "empty" })
  })

  it("bounds quantities and the number of lines", async () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ variant_id: `v${i}`, quantity: 5000 }))
    const { d, added } = deps(source({ items: many }))
    await restoreIntoNewCart(d, "x", null)
    expect(added).toHaveLength(50)
    expect(added[0][1].quantity).toBe(99)
  })
})
