import { DEFAULT_DEALS_FEES_SETTINGS, normaliseSettings } from "../settings"

describe("settings defaults", () => {
  it("every customer-facing rule is OFF, with the old app's values", () => {
    const d = DEFAULT_DEALS_FEES_SETTINGS
    expect(d.first_order_free_shipping_enabled).toBe(false)
    expect(d.crypto_discount_enabled).toBe(false)
    expect(d.cashapp_fee_enabled).toBe(false)
    expect(d.first_order_min_subtotal_cents).toBe(4900)
    expect(d.crypto_discount_percent).toBe(5)
    expect(d.cashapp_fee_percent).toBe(5)
    expect(d.promotion_caps).toEqual([{ code: "FIRE20", max_discount_cents: 10_000 }])
  })
  it("warns about a mix-and-match saving above 40% by default (a warning only, 0 switches it off)", () => {
    expect(DEFAULT_DEALS_FEES_SETTINGS.deal_max_saving_percent).toBe(40)
    expect(normaliseSettings({ deal_max_saving_percent: 0 }).deal_max_saving_percent).toBe(0)
    expect(normaliseSettings({ deal_max_saving_percent: 25.456 }).deal_max_saving_percent).toBe(25.46)
    expect(normaliseSettings({ deal_max_saving_percent: 400 }).deal_max_saving_percent).toBe(100)
    expect(normaliseSettings({ deal_max_saving_percent: -3 }).deal_max_saving_percent).toBe(0)
    expect(normaliseSettings({ deal_max_saving_percent: "x" }).deal_max_saving_percent).toBe(40)
  })
  it("a missing row reads as the defaults", () => {
    expect(normaliseSettings(null)).toEqual(DEFAULT_DEALS_FEES_SETTINGS)
    expect(normaliseSettings({})).toEqual(DEFAULT_DEALS_FEES_SETTINGS)
  })
})

describe("normaliseSettings", () => {
  it("clamps percents and thresholds and falls back on garbage", () => {
    const s = normaliseSettings({ crypto_discount_percent: 500, cashapp_fee_percent: "x", first_order_min_subtotal_cents: -5, crypto_discount_enabled: "yes" })
    expect(s.crypto_discount_percent).toBe(50)
    expect(s.cashapp_fee_percent).toBe(5)
    expect(s.first_order_min_subtotal_cents).toBe(0)
    expect(s.crypto_discount_enabled).toBe(false)
  })
  it("keeps two decimals of a percent", () => {
    expect(normaliseSettings({ cashapp_fee_percent: 2.567 }).cashapp_fee_percent).toBe(2.57)
  })
  it("cleans the promotion caps: upper case, unique, valid", () => {
    const s = normaliseSettings({
      promotion_caps: [
        { code: " fire20 ", max_discount_cents: 10_000.4 },
        { code: "FIRE20", max_discount_cents: 5 },
        { code: "", max_discount_cents: 5 },
        { code: "BAD", max_discount_cents: -1 },
      ],
    })
    expect(s.promotion_caps).toEqual([{ code: "FIRE20", max_discount_cents: 10_000 }])
  })
  it("an empty cap list is kept empty (not reset to the default)", () => {
    expect(normaliseSettings({ promotion_caps: [] }).promotion_caps).toEqual([])
  })
})
