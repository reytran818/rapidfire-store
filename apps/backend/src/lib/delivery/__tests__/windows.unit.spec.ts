import {
  deliverySettingsSchema,
  generateWindows,
  normalizeZip,
  windowProblem,
} from "../windows"

const settings = () =>
  deliverySettingsSchema.parse({
    enabled: true,
    areas: [{ name: "Test area", zips: ["90001"] }],
    hours: {
      "0": { open: "00:00", close: "05:00" },
      "1": { open: "09:00", close: "17:00" },
    },
    window_minutes: 60,
    lead_minutes: 0,
    cutoff: "16:00",
    capacity: 1,
    days_ahead: 8,
    closed_dates: [],
  })

describe("delivery windows", () => {
  it("defaults off without invented coverage or hours", () => {
    const s = deliverySettingsSchema.parse({})
    expect(s.enabled).toBe(false)
    expect(
      generateWindows(s, "90001", new Date("2026-03-01T08:00:00Z")),
    ).toEqual([])
  })
  it("normalizes ZIP+4 but refuses malformed ZIPs", () => {
    expect(normalizeZip("90001-1234")).toBe("90001")
    expect(normalizeZip("9000")).toBe(null)
  })
  it("requires complete settings before enabling", () => {
    expect(() => deliverySettingsSchema.parse({ enabled: true })).toThrow()
    expect(() =>
      deliverySettingsSchema.parse({ ...settings(), window_minutes: 0 }),
    ).toThrow()
    expect(() =>
      deliverySettingsSchema.parse({
        ...settings(),
        hours: { "1": { open: "17:00", close: "09:00" } },
      }),
    ).toThrow()
  })
  it("skips nonexistent spring-forward boundaries", () => {
    const windows = generateWindows(
      settings(),
      "90001",
      new Date("2026-03-08T07:00:00Z"),
    ).filter((w) => w.day === "2026-03-08")
    expect(windows.map((w) => w.start)).toEqual([
      "2026-03-08T08:00:00.000Z",
      "2026-03-08T10:00:00.000Z",
      "2026-03-08T11:00:00.000Z",
    ])
  })
  it("uses the earlier repeated autumn boundary and never duplicates a window", () => {
    const windows = generateWindows(
      settings(),
      "90001",
      new Date("2026-11-01T06:00:00Z"),
    ).filter((w) => w.day === "2026-11-01")
    expect(windows[1].start).toBe("2026-11-01T08:00:00.000Z")
    expect(new Set(windows.map((w) => w.start)).size).toBe(windows.length)
    expect(windows[1].end).toBe("2026-11-01T10:00:00.000Z")
  })
  it("applies cutoff, lead time, closed dates, ZIP and horizon in LA", () => {
    const s = settings()
    expect(
      generateWindows(s, "90210", new Date("2026-03-09T15:00:00Z")),
    ).toEqual([])
    expect(
      generateWindows(s, "90001", new Date("2026-03-09T23:00:00Z")).some(
        (w) => w.day === "2026-03-09",
      ),
    ).toBe(false)
    s.lead_minutes = 120
    expect(
      generateWindows(s, "90001", new Date("2026-03-09T16:00:00Z"))[0].start,
    ).toBe("2026-03-09T18:00:00.000Z")
    s.closed_dates = ["2026-03-09"]
    expect(
      generateWindows(s, "90001", new Date("2026-03-09T15:00:00Z")).some(
        (w) => w.day === "2026-03-09",
      ),
    ).toBe(false)
  })
  it("rejects another cart, expiry, closure and capacity before payment", () => {
    const now = new Date("2026-03-09T15:00:00Z")
    const w = generateWindows(settings(), "90001", now)[0]
    const hold = {
      ...w,
      cart_id: "cart_a",
      zip: "90001",
      expires_at: "2026-03-09T15:15:00Z",
      released_at: null,
    }
    expect(windowProblem(settings(), "cart_a", "90001", hold, 1, now)).toBe(
      null,
    )
    expect(windowProblem(settings(), "cart_b", "90001", hold, 1, now)).toMatch(
      /another cart/,
    )
    expect(windowProblem(settings(), "cart_a", "90001", hold, 2, now)).toMatch(
      /full/,
    )
    expect(
      windowProblem(
        settings(),
        "cart_a",
        "90001",
        { ...hold, expires_at: now.toISOString() },
        1,
        now,
      ),
    ).toMatch(/expired/)
    expect(
      windowProblem(
        { ...settings(), closed_dates: [w.day] },
        "cart_a",
        "90001",
        hold,
        1,
        now,
      ),
    ).toMatch(/available/)
    expect(windowProblem(settings(), "cart_a", "90210", hold, 1, now)).toMatch(
      /area/,
    )
    expect(
      windowProblem(
        { ...settings(), enabled: false },
        "cart_b",
        "90210",
        null,
        5,
        now,
      ),
    ).toBe(null)
  })
})
