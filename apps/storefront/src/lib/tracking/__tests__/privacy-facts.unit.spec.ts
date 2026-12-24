jest.mock("server-only", () => ({}), { virtual: true })

import { privacyChoiceBlocks } from "@lib/content/legal"
import { getTrackingConfig } from "../config"
import { privacyFacts } from "../privacy-facts"

const ALL_IDS = {
  NEXT_PUBLIC_GA4_ID: "G-ABCD1234",
  NEXT_PUBLIC_META_PIXEL_ID: "1234567890",
  NEXT_PUBLIC_TIKTOK_PIXEL_ID: "ABCDEFGH12",
  NEXT_PUBLIC_CLARITY_ID: "abcdef12",
}

// The privacy page's "currently runs" text is generated from these facts: with tracking off it must not name a pixel.
describe("privacy page facts follow TRACKING_ENABLED", () => {
  it("names no pixel while tracking is off, even with every id set", () => {
    const facts = privacyFacts(getTrackingConfig({ ...ALL_IDS, CONSENT_MODE: "opt-out" }))
    expect(facts).toMatchObject({ ga4: false, meta: false, tiktok: false, clarity: false, firstPartyCounting: false })
    const text = JSON.stringify(privacyChoiceBlocks(facts))
    expect(text).not.toMatch(/Google Analytics|Meta Pixel|TikTok Pixel|Clarity/)
  })

  it("names the pixels that are set once tracking is on", () => {
    const facts = privacyFacts(getTrackingConfig({ ...ALL_IDS, TRACKING_ENABLED: "true", CONSENT_MODE: "opt-out" }))
    expect(facts).toMatchObject({ ga4: true, meta: true, tiktok: true, clarity: true, firstPartyCounting: true })
    const text = JSON.stringify(privacyChoiceBlocks(facts))
    expect(text).toMatch(/Google Analytics/)
  })
})

// The footer control renders only with TRACKING_ENABLED=true (showsPrivacyChoice), so the privacy copy names it only then.
describe("privacy page names the footer choice only when the footer shows it", () => {
  it("with tracking off (opt-out, the shipped default) it names no footer control and no opt-out promise", () => {
    const blocks = privacyChoiceBlocks(privacyFacts(getTrackingConfig({ ...ALL_IDS, CONSENT_MODE: "opt-out" })))
    const text = JSON.stringify(blocks)
    expect(text).not.toMatch(/footer|Global Privacy Control|stops/)
    expect(blocks.choice).toEqual([])
    expect(text).toMatch(/nothing is collected/i)
  })

  it("with tracking on it names the footer control and the Global Privacy Control signal", () => {
    const blocks = privacyChoiceBlocks(privacyFacts(getTrackingConfig({ ...ALL_IDS, TRACKING_ENABLED: "true", CONSENT_MODE: "opt-out" })))
    expect(JSON.stringify(blocks)).toMatch(/footer/)
    expect(JSON.stringify(blocks)).toMatch(/Global Privacy Control/)
  })

  it.each(["notice", "off"] as const)("with tracking off and CONSENT_MODE=%s it claims no notice, no signal and no choice", (mode) => {
    const blocks = privacyChoiceBlocks(privacyFacts(getTrackingConfig({ ...ALL_IDS, CONSENT_MODE: mode })))
    const text = JSON.stringify(blocks)
    expect(text).not.toMatch(/notice explains|footer|Global Privacy Control|stops/i)
    expect(blocks.choice).toEqual([])
    expect(text).toMatch(/nothing is collected/i)
  })

  it("with tracking on and CONSENT_MODE=notice the notice line is kept", () => {
    const blocks = privacyChoiceBlocks(privacyFacts(getTrackingConfig({ ...ALL_IDS, TRACKING_ENABLED: "true", CONSENT_MODE: "notice" })))
    expect(JSON.stringify(blocks)).toMatch(/notice explains/i)
  })
})
