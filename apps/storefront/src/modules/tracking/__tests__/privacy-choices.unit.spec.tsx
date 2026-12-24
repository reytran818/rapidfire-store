jest.mock("server-only", () => ({}), { virtual: true })

import { renderToStaticMarkup } from "react-dom/server"
import { getTrackingConfig, showsPrivacyChoice } from "@lib/tracking/config"
import PrivacyChoices from "@modules/tracking/privacy-choices"

const LABEL = "Do Not Sell or Share My Personal Information"

describe("footer privacy choice", () => {
  it("is shown only for opt-out with tracking on (the footer's condition)", () => {
    const on = getTrackingConfig({ TRACKING_ENABLED: "true" })
    expect(showsPrivacyChoice(on)).toBe(true)
    expect(renderToStaticMarkup(<PrivacyChoices mode={on.consentMode} />)).toContain(LABEL)
  })

  it("is absent when tracking is off, in every mode (nothing is collected)", () => {
    for (const CONSENT_MODE of [undefined, "opt-out", "notice", "off"]) {
      const off = getTrackingConfig({ CONSENT_MODE })
      expect(off.enabled).toBe(false)
      expect(showsPrivacyChoice(off)).toBe(false)
    }
  })

  it("is absent for off and notice even with tracking on", () => {
    for (const CONSENT_MODE of ["off", "notice"]) {
      const config = getTrackingConfig({ TRACKING_ENABLED: "true", CONSENT_MODE })
      expect(showsPrivacyChoice(config)).toBe(false)
    }
  })

  it("the component itself renders nothing outside opt-out", () => {
    expect(renderToStaticMarkup(<PrivacyChoices mode="off" />)).toBe("")
    expect(renderToStaticMarkup(<PrivacyChoices mode="notice" />)).toBe("")
  })
})
