import { DEFAULT_LIFECYCLE_SETTINGS, publicSettings, validateSettingsPatch } from "../../lifecycle/settings"

const current = { abandoned_first_delay_hours: 24, abandoned_second_delay_hours: 72 }

describe("reorder reminder switch", () => {
  it("is off by default, so nothing is marketed until the owner turns it on", () => {
    expect(DEFAULT_LIFECYCLE_SETTINGS.reorder_reminders_enabled).toBe(false)
    expect(publicSettings({ key: "default", ...DEFAULT_LIFECYCLE_SETTINGS }).reorder_reminders_enabled).toBe(false)
  })

  it("accepts only true or false", () => {
    expect(validateSettingsPatch({ reorder_reminders_enabled: true }, current)).toEqual({
      ok: true,
      patch: { reorder_reminders_enabled: true },
    })
    const bad = validateSettingsPatch({ reorder_reminders_enabled: "yes" }, current)
    expect(bad.ok).toBe(false)
  })
})
