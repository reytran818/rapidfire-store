import { applySettingsPatch, normaliseSettings, SettingsPatchSchema } from "../settings"
import { DEFAULT_SETTINGS } from "../config"
import { roundToPack } from "../engine"

it("round-trips explicit gram, count and legacy brand pack units", () => {
  const patch = SettingsPatchSchema.parse({ brands: {
    flower: { pack_size: 3.5, pack_size_unit: "g" },
    packs: { pack_size: 8, pack_size_unit: "units" },
    old: { pack_size: 8, pack_size_unit: "legacy_pool_units" },
    single: { pack_size: 1, pack_size_unit: "legacy_pool_units" },
    count: { pack_size: 1, pack_size_unit: "units" },
  } })
  expect(normaliseSettings(applySettingsPatch(DEFAULT_SETTINGS, patch)).brands).toEqual(patch.brands)
  expect(SettingsPatchSchema.safeParse({ brands: { flower: { pack_size: 8, pack_size_unit: "oz" } } }).success).toBe(false)
  expect(SettingsPatchSchema.safeParse({ brands: { flower: { pack_size: 0.5, pack_size_unit: "g" } } }).success).toBe(true)
  expect(SettingsPatchSchema.safeParse({ brands: { packs: { pack_size: 3.5, pack_size_unit: "units" } } }).success).toBe(false)
  expect(normaliseSettings({ brands: { old: { pack_size: 8 } } }).brands.old).toEqual({ pack_size: 8, pack_size_unit: "legacy_pool_units" })
})

it.each([[3.1, 3.5, 3.5], [0.1, 0.5, 0.5], [7.1, 3.5, 10.5], [4, 8, 8]])("rounds %s to a whole physical pack of %s", (need, pack, expected) => {
  expect(roundToPack(need, pack)).toBe(expected)
})
