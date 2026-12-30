jest.mock("server-only", () => ({}), { virtual: true })
jest.mock("@lib/config", () => ({ sdk: { client: { fetch: jest.fn() } } }))

import { readFileSync } from "node:fs"
import { join } from "node:path"
import { sdk } from "@lib/config"
import { defaultDashboardBlocks } from "@modules/account/components/overview/dashboard"
import { parseContact } from "@lib/content/contact"
import { contactEnv, dashboardBlocksFrom, getContact, getNewWindowDays, getShopInfo, minimumFrom } from "../shop-info"

const fetchMock = sdk.client.fetch as jest.Mock
const OLD_ENV = process.env

beforeEach(() => {
  fetchMock.mockReset()
  process.env = { ...OLD_ENV }
  delete process.env.CONTACT_PHONE
  delete process.env.CONTACT_HOURS
  delete process.env.NEW_PRODUCT_WINDOW_DAYS
})
afterAll(() => { process.env = OLD_ENV })

describe("shop info from the backend", () => {
  it("a failed or odd answer means no stored values: the shop's own server settings apply, as before", async () => {
    fetchMock.mockRejectedValue(new Error("down"))
    expect(await getShopInfo()).toEqual({})
    fetchMock.mockResolvedValue({ settings: null })
    expect(await getShopInfo()).toEqual({})
    process.env.CONTACT_PHONE = "+14155550100"
    process.env.NEW_PRODUCT_WINDOW_DAYS = "14"
    fetchMock.mockRejectedValue(new Error("down"))
    expect((await getContact()).channels.map((c) => c.id)).toEqual(["phone"])
    expect(await getNewWindowDays()).toBe(14)
  })

  it("reads the cached route with the tag the backend event expires", async () => {
    fetchMock.mockResolvedValue({ settings: {} })
    await getShopInfo()
    expect(fetchMock).toHaveBeenCalledWith("/store/shop-info", { method: "GET", next: { revalidate: 300, tags: ["shop-settings"] } })
  })

  it("stored contact values win over the server variables and still pass the shop's own checks", async () => {
    process.env.CONTACT_PHONE = "+14155550100"
    fetchMock.mockResolvedValue({ settings: { "business.contact_phone": "+14155550111", "business.contact_hours": "Mon to Fri", "business.contact_telegram": "x" } })
    const contact = await getContact()
    expect(contact.channels.find((c) => c.id === "phone")?.href).toBe("tel:+14155550111")
    expect(contact.hours).toBe("Mon to Fri")
    // an invalid stored value is not shown (parseContact refuses it), never replaced by markup
    expect(contact.channels.some((c) => c.id === "telegram")).toBe(false)
  })

  it("contactEnv leaves everything else alone and ignores empty values", () => {
    const merged = contactEnv({ CONTACT_PHONE: "+14155550100", OTHER: "x" }, { "business.contact_phone": " ", "business.contact_hours": "Daily" })
    expect(merged).toEqual({ CONTACT_PHONE: "+14155550100", OTHER: "x", CONTACT_HOURS: "Daily" })
    expect(parseContact(merged).hours).toBe("Daily")
  })

  it("the New window: stored value, else server variable, else 30; out-of-range is ignored", async () => {
    fetchMock.mockResolvedValue({ settings: { "orders.new_product_days": 10 } })
    expect(await getNewWindowDays()).toBe(10)
    fetchMock.mockResolvedValue({ settings: { "orders.new_product_days": 9999 } })
    expect(await getNewWindowDays()).toBe(30)
    fetchMock.mockResolvedValue({ settings: {} })
    expect(await getNewWindowDays()).toBe(30)
  })

  it("dashboard blocks: a block the shop added after staff saved shows at its default place (an invented id)", () => {
    const defaults = ["current", "buyAgain", "recent", "invented", "credit", "viewed"]
    const saved = { "dashboard.blocks": ["current", "credit", "buyAgain", "recent", "viewed"], "dashboard.hidden": ["recent"] }
    expect(dashboardBlocksFrom(saved, defaults)).toEqual(["current", "credit", "buyAgain", "invented", "viewed"])
    expect(dashboardBlocksFrom({ ...saved, "dashboard.hidden": ["invented"] }, defaults)).toEqual(["current", "credit", "buyAgain", "recent", "viewed"])
  })

  it("dashboard blocks: the admin page lists exactly the blocks the dashboard has, in the same order", () => {
    const source = readFileSync(join(__dirname, "../../../../../backend/src/lib/shop-settings/definitions.ts"), "utf8")
    const list = source.slice(source.indexOf("export const DASHBOARD_BLOCKS"), source.indexOf("export type DashboardBlockId"))
    expect(Array.from(list.matchAll(/id: "(\w+)"/g), (match) => match[1])).toEqual([...defaultDashboardBlocks])
  })

  it("dashboard blocks: unknown ids dropped, duplicates removed, the current order always first", () => {
    expect(dashboardBlocksFrom({})).toBeUndefined()
    expect(dashboardBlocksFrom({ "dashboard.blocks": ["credit", "made_up", "recent", "credit", "current"], "dashboard.hidden": ["buyAgain", "guestNote", "refer", "suggestions", "viewed"] })).toEqual(["current", "credit", "recent"])
    // Nothing in the order list and nothing hidden: every default shows.
    expect(dashboardBlocksFrom({ "dashboard.blocks": [] })).toEqual(["current", "buyAgain", "recent", "guestNote", "credit", "refer", "suggestions", "viewed"])
    expect(dashboardBlocksFrom({ "dashboard.blocks": ["current", "credit"], "dashboard.hidden": ["recent", "viewed", "buyAgain", "guestNote", "refer", "suggestions"] })).toEqual(["current", "credit"])
  })
})

describe("minimum order and rewards from the shop info", () => {
  it("the stored number (0 included) wins; without one the shop's own variable stays", () => {
    expect(minimumFrom({ "orders.minimum_order": 40 }, 25)).toBe(40)
    expect(minimumFrom({ "orders.minimum_order": 0 }, 25)).toBe(0)
    expect(minimumFrom({}, 25)).toBe(25)
    expect(minimumFrom({ "orders.minimum_order": -3 as never }, 25)).toBe(25)
  })
})
