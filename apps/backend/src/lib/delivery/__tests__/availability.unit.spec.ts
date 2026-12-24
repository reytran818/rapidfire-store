import { availableWindows, publicHold } from "../availability"
import { deliverySettingsSchema } from "../windows"

const now = new Date("2026-03-09T15:00:00Z")
const settings = deliverySettingsSchema.parse({
  enabled: true,
  areas: [{ name: "Test", zips: ["90001"] }],
  hours: { "1": { open: "09:00", close: "12:00" } },
  lead_minutes: 0,
  cutoff: "16:00",
  capacity: 1,
})
describe("delivery availability", () => {
  it("hides full windows and offers the next available without exposing cart ids", async () => {
    const service = {
      settings: async () => settings,
      hold: async () => null,
      listDeliveryHolds: async () => [
        {
          cart_id: "cart_other",
          start: "2026-03-09T16:00:00.000Z",
          end: "2026-03-09T17:00:00.000Z",
          expires_at: "2026-03-09T15:10:00Z",
          released_at: null,
        },
      ],
    }
    const data = await availableWindows(
      {
        resolve: (key) =>
          key === "query"
            ? { graph: async () => ({ data: [{ id: "cart_a" }] }) }
            : service,
      },
      "90001",
      "cart_a",
      now,
    )
    expect(data.windows[0].start).toBe("2026-03-09T17:00:00.000Z")
    expect(JSON.stringify(data)).not.toContain("cart_other")
  })
  it("includes a cart's own reserved place but ignores other expired holds", async () => {
    const service = {
      settings: async () => settings,
      hold: async () => null,
      listDeliveryHolds: async () => [
        {
          cart_id: "cart_a",
          start: "2026-03-09T16:00:00.000Z",
          end: "2026-03-09T17:00:00.000Z",
          expires_at: "2026-03-09T15:10:00Z",
          released_at: null,
        },
        {
          cart_id: "cart_b",
          start: "2026-03-09T17:00:00.000Z",
          end: "2026-03-09T18:00:00.000Z",
          expires_at: "2026-03-09T14:59:00Z",
          released_at: null,
        },
      ],
    }
    expect(
      (
        await availableWindows(
          {
            resolve: (key) =>
              key === "query"
                ? { graph: async () => ({ data: [{ id: "cart_a" }] }) }
                : service,
          },
          "90001",
          "cart_a",
          now,
        )
      ).windows,
    ).toHaveLength(3)
  })
  it("does not read holds or areas with the feature off", async () => {
    const listDeliveryHolds = jest.fn()
    const result = await availableWindows(
      {
        resolve: (key) =>
          key === "query"
            ? { graph: async () => ({ data: [{ id: "cart_a" }] }) }
            : {
                settings: async () => deliverySettingsSchema.parse({}),
                listDeliveryHolds,
              },
      },
      "90001",
      "cart_a",
      now,
    )
    expect(result.enabled).toBe(false)
    expect(listDeliveryHolds).not.toHaveBeenCalled()
  })
})

it("retains canceled order window history while hiding released checkout holds", () => {
  const hold = {
    id: "hold_a",
    cart_id: "cart_a",
    order_id: "order_a",
    start: "2026-03-09T16:00:00Z",
    end: "2026-03-09T17:00:00Z",
    day: "2026-03-09",
    zip: "90001",
    released_at: now,
    expires_at: null,
    eta: null,
    needs_attention: false,
    attention_reason: null,
  }
  expect(publicHold(hold)).toBeNull()
  expect(publicHold(hold, true)?.start).toBe(hold.start)
  expect(JSON.stringify(publicHold(hold, true))).not.toContain("cart_a")
})
