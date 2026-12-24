import {
  DEFAULT_AUTO_CANCEL_HOURS,
  DEFAULT_MAX_OPEN_UNPAID,
  DEFAULT_REPORTED_GRACE_HOURS,
  loadCashAppConfig,
  normalizeCashtag,
} from "../lib/config"
import { buildPayUrl, buildSessionData, CASHAPP_SESSION_KEYS } from "../lib/session"

describe("Cash App env validation", () => {
  it("disables the rail when CASHAPP_CASHTAG is unset", () => {
    const config = loadCashAppConfig({})
    expect(config.cashtag).toBeUndefined()
    expect(config.problems.join(" ")).toContain("CASHAPP_CASHTAG is not set")
    expect(config.autoCancelHours).toBe(DEFAULT_AUTO_CANCEL_HOURS)
    expect(config.reportedGraceHours).toBe(DEFAULT_REPORTED_GRACE_HOURS)
  })

  it("accepts a cashtag with or without the $", () => {
    expect(loadCashAppConfig({ CASHAPP_CASHTAG: "$RapidFire" }).cashtag).toBe("RapidFire")
    expect(loadCashAppConfig({ CASHAPP_CASHTAG: " rapid_fire-1 " }).cashtag).toBe("rapid_fire-1")
    expect(loadCashAppConfig({ CASHAPP_CASHTAG: "$RapidFire" }).problems).toEqual([])
  })

  it("refuses invalid cashtags", () => {
    for (const bad of ["$", "$$cash", "12345", "has space", "a".repeat(21), "cash/../x"]) {
      expect(normalizeCashtag(bad)).toBeUndefined()
      const config = loadCashAppConfig({ CASHAPP_CASHTAG: bad })
      expect(config.cashtag).toBeUndefined()
      expect(config.problems.join(" ")).toContain("not a valid cashtag")
    }
  })

  it("reads the auto-cancel window and falls back on bad values", () => {
    expect(loadCashAppConfig({ CASHAPP_AUTO_CANCEL_HOURS: "72" }).autoCancelHours).toBe(72)
    expect(loadCashAppConfig({ CASHAPP_AUTO_CANCEL_HOURS: "1.5" }).autoCancelHours).toBe(1.5)
    for (const bad of ["0", "0.5", "-4", "abc", "100000"]) {
      const config = loadCashAppConfig({ CASHAPP_AUTO_CANCEL_HOURS: bad })
      expect(config.autoCancelHours).toBe(DEFAULT_AUTO_CANCEL_HOURS)
      expect(config.problems.join(" ")).toContain("CASHAPP_AUTO_CANCEL_HOURS")
    }
    expect(loadCashAppConfig({ CASHAPP_REPORTED_GRACE_HOURS: "0" }).reportedGraceHours).toBe(0)
  })

  it("the old fee variable has no effect and says where the fee is set now", () => {
    const config = loadCashAppConfig({ CASHAPP_CASHTAG: "RapidFire", CASHAPP_PROCESSING_FEE_PERCENT: "5" })
    expect("processingFeePercent" in config).toBe(false)
    expect(config.problems.join(" ")).toContain("Deals & fees")
    expect(loadCashAppConfig({ CASHAPP_CASHTAG: "RapidFire", CASHAPP_PROCESSING_FEE_PERCENT: "0" }).problems).toEqual([])
  })
})
