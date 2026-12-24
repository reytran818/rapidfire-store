jest.mock("server-only", () => ({}), { virtual: true })

import { getTrackingConfig, parseConsentMode } from "../config"

describe("tracking config: consent mode default", () => {
  it("is opt-out when CONSENT_MODE is unset, empty or invalid", () => {
    expect(parseConsentMode(undefined)).toBe("opt-out")
    expect(parseConsentMode("")).toBe("opt-out")
    expect(parseConsentMode("  ")).toBe("opt-out")
    expect(parseConsentMode("maybe")).toBe("opt-out")
    expect(getTrackingConfig({}).consentMode).toBe("opt-out")
  })

  it("keeps off and notice selectable, case and space insensitive", () => {
    expect(parseConsentMode("off")).toBe("off")
    expect(parseConsentMode(" Notice ")).toBe("notice")
    expect(parseConsentMode("OPT-OUT")).toBe("opt-out")
    expect(getTrackingConfig({ CONSENT_MODE: "off" }).consentMode).toBe("off")
    expect(getTrackingConfig({ NEXT_PUBLIC_CONSENT_MODE: "notice" }).consentMode).toBe("notice")
  })

  it("keeps tracking off unless TRACKING_ENABLED is true", () => {
    expect(getTrackingConfig({}).enabled).toBe(false)
    expect(getTrackingConfig({ TRACKING_ENABLED: "yes" }).enabled).toBe(false)
    expect(getTrackingConfig({ TRACKING_ENABLED: "true" }).enabled).toBe(true)
    expect(getTrackingConfig({ FINGERPRINT_ENABLED: "true" }).fingerprint).toBe(false)
  })
})
