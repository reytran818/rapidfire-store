import { publicKindsOf } from "../public-kinds"
import { emitShopSettingsChanged } from "../revalidate"
import { Modules } from "@medusajs/framework/utils"
import { POST } from "../../../api/admin/loyalty/settings/route"

jest.mock("../../loyalty/service", () => ({ loyaltyService: () => ({ saveSettings: async (body: object) => body }) }))

describe("what a saved setting reaches in the shop", () => {
  it("names only the parts that depend on a public key", () => {
    expect(publicKindsOf(["business.contact_phone", "business.contact_hours"])).toEqual(["contact"])
    expect(publicKindsOf(["orders.new_product_days"])).toEqual(["new_window"])
    expect(publicKindsOf(["dashboard.hidden", "dashboard.blocks"])).toEqual(["dashboard"])
    expect(publicKindsOf(["orders.minimum_order", "business.contact_email"])).toEqual(["contact", "order_minimum"])
    expect(publicKindsOf(["rewards.on"])).toEqual(["rewards"])
  })

  it("an alert list, email wording, the photo switch or the postal address reach nothing", () => {
    expect(publicKindsOf(["alerts.security", "emails.copy.welcome", "photos.web_ready", "business.postal_address", "business.support_email", "orders.cashapp_auto_cancel_hours"])).toEqual([])
  })

  it("emits only for a public key, and says which kinds", async () => {
    const emitted: unknown[] = []
    const container = { resolve: (key: string) => (key === Modules.EVENT_BUS ? { emit: async (m: unknown) => void emitted.push(m) } : undefined) }
    await emitShopSettingsChanged(container, ["alerts.security", "emails.back_in_stock_enabled"])
    expect(emitted).toEqual([])
    await emitShopSettingsChanged(container, ["alerts.security", "business.contact_sms"])
    expect(emitted).toEqual([{ name: "shop-settings.updated", data: { kinds: ["contact"] } }])
  })

  it("switching Rewards on or off refreshes the Help page; another rewards number does not", async () => {
    const emitted: unknown[] = []
    const scope = { resolve: (key: string) => (key === Modules.EVENT_BUS ? { emit: async (m: unknown) => void emitted.push(m) } : undefined) }
    const save = (body: object) => POST({ scope, body } as never, { json: () => undefined } as never)
    await save({ hold_days: 7 })
    expect(emitted).toEqual([])
    await save({ program_enabled: false })
    expect(emitted).toEqual([{ name: "shop-settings.updated", data: { kinds: ["rewards"] } }])
  })
})
