import { buildAbout } from "../about"
import { parseContact } from "../contact"
import { buildFaq, faqEntries, faqHasPlaceholder, type FaqFeatures } from "../faq"
import { SHIPPING_TIERS, paymentKindOf } from "../facts"
import { LEGAL_PAGES, legalSections } from "../legal"
import { hasPlaceholder, placeholderCount, sectionsHavePlaceholder } from "../placeholder"

const features = (over: Partial<FaqFeatures> = {}): FaqFeatures => ({
  payments: ["card", "crypto", "cashapp"],
  affiliateAccepting: true,
  rewards: false,
  orderMinimum: 0,
  contact: { channels: [], hours: null },
  ...over,
})

const ids = (f: FaqFeatures) => buildFaq(f).flatMap((g) => g.items.map((i) => i.id))

describe("contact channels", () => {
  it("shows nothing when nothing is set", () => {
    expect(parseContact({})).toEqual({ channels: [], hours: null })
    expect(parseContact({ CONTACT_PHONE: "  ", CONTACT_EMAIL: "" }).channels).toEqual([])
  })

  it("builds links for each valid channel", () => {
    const c = parseContact({
      CONTACT_PHONE: "+1 (415) 555-0100",
      CONTACT_SMS: "4155550101",
      CONTACT_EMAIL: "help@example.com",
      CONTACT_TELEGRAM: "@RapidFireHelp",
      CONTACT_WHATSAPP: "+14155550102",
      CONTACT_SIGNAL: "https://signal.me/#eu/abcDEF123",
      CONTACT_HOURS: "Mon to Fri, 11 to 8 ET",
    })
    expect(c.channels.map((x) => [x.id, x.href])).toEqual([
      ["phone", "tel:+14155550100"],
      ["sms", "sms:+4155550101"],
      ["email", "mailto:help@example.com"],
      ["telegram", "https://t.me/RapidFireHelp"],
      ["whatsapp", "https://wa.me/14155550102"],
      ["signal", "https://signal.me/#eu/abcDEF123"],
    ])
    expect(c.hours).toBe("Mon to Fri, 11 to 8 ET")
  })

  it("drops invalid values instead of linking them", () => {
    const c = parseContact({
      CONTACT_PHONE: "call me",
      CONTACT_EMAIL: "not an email",
      CONTACT_TELEGRAM: "x",
      CONTACT_WHATSAPP: "12",
      CONTACT_SIGNAL: "javascript:alert(1)",
    })
    expect(c.channels).toEqual([])
  })
})

describe("Help / FAQ", () => {
  it("states only facts the code knows and leaves the rest as placeholders", () => {
    const groups = buildFaq(features())
    const text = JSON.stringify(groups)
    expect(text).toContain("21 or older")
    expect(text).toContain(`$${SHIPPING_TIERS.standardFee.toFixed(2)}`)
    expect(text).toContain(`$${SHIPPING_TIERS.freeFrom.toFixed(2)}`)
    // delivery area/time and returns are the owner's: placeholders
    const placeholders = groups.flatMap((g) => g.items).filter((i) => hasPlaceholder(i.blocks)).map((i) => i.id)
    expect(placeholders).toEqual(expect.arrayContaining(["delivery-area", "delivery-time", "returns"]))
    expect(faqHasPlaceholder(groups)).toBe(true)
  })

  it("keeps placeholders out of the FAQPage entries", () => {
    const groups = buildFaq(features())
    const entries = faqEntries(groups)
    const questions = entries.map((e) => e.question)
    expect(questions).toContain("How old do I need to be to order?")
    expect(questions).toContain("Can I write a review?")
    expect(questions).not.toContain("Where do you deliver, and when?")
    expect(JSON.stringify(entries)).not.toMatch(/PLACEHOLDER|Owner:|Counsel:/)
    expect(entries.every((e) => e.answer.length > 0)).toBe(true)
  })

  it("shows payment answers only for enabled methods", () => {
    expect(ids(features({ payments: ["cashapp"] }))).toEqual(expect.arrayContaining(["cashapp"]))
    expect(ids(features({ payments: ["cashapp"] }))).not.toContain("crypto")
    expect(ids(features({ payments: ["crypto"] }))).not.toContain("cashapp")
    expect(ids(features({ payments: [] }))).not.toEqual(expect.arrayContaining(["cashapp", "crypto"]))
  })

  it("shows affiliate, rewards, minimum and contact only when on or set", () => {
    const off = ids(features({ affiliateAccepting: false }))
    expect(off).not.toContain("affiliate")
    expect(off).not.toContain("rewards")
    expect(off).not.toContain("minimum")
    expect(off).not.toContain("contact")
    const on = ids(
      features({
        rewards: true,
        orderMinimum: 30,
        contact: { channels: [{ id: "email", label: "Email", display: "a@b.com", href: "mailto:a@b.com" }], hours: null },
      })
    )
    expect(on).toEqual(expect.arrayContaining(["affiliate", "rewards", "minimum", "contact"]))
  })

  it("does not use words the California copy rules forbid", () => {
    const text = JSON.stringify(buildFaq(features())).toLowerCase()
    for (const word of ["premium", "best", "cure", "relax", "pain", "sleep", "safe", "lab-tested", "fast delivery", "free gift"]) {
      expect(text).not.toContain(word)
    }
  })

  it("lists crypto from the configured coins, not a fixed list", () => {
    const withOptions = JSON.stringify(buildFaq(features({ cryptoOptions: ["BTC on Bitcoin", "USDC on Ethereum"] })))
    expect(withOptions).toContain("BTC on Bitcoin, USDC on Ethereum")
    const without = JSON.stringify(buildFaq(features()))
    expect(without).not.toMatch(/Bitcoin|Ethereum|Polygon/)
  })

  it("makes no claim about how discounts count toward shipping (an open owner decision)", () => {
    expect(JSON.stringify(buildFaq(features()))).not.toMatch(/after (?:any )?discounts|net of/i)
    for (const page of LEGAL_PAGES) expect(JSON.stringify(legalSections(page.slug))).not.toMatch(/after (?:any )?discounts|net of/i)
  })

  it("maps payment providers to kinds and ignores the test provider", () => {
    expect(paymentKindOf("pp_octopay_native")).toBe("card")
    expect(paymentKindOf("pp_crypto_default")).toBe("crypto")
    expect(paymentKindOf("pp_cashapp_default")).toBe("cashapp")
    expect(paymentKindOf("pp_system_default")).toBeNull()
  })
})

describe("About", () => {
  it("claims nothing it cannot know: story and licence are placeholders", () => {
    const sections = buildAbout({ categories: ["Flower", "Vapes"], payments: [], contact: { channels: [], hours: null } })
    expect(sectionsHavePlaceholder(sections)).toBe(true)
    expect(placeholderCount(sections)).toBeGreaterThanOrEqual(2)
    // Placeholder notes tell the owner what NOT to claim; the stated (non-placeholder) text must hold no claim.
    const stated = JSON.stringify(sections.map((s) => s.blocks.filter((b) => b.kind !== "placeholder"))).toLowerCase()
    for (const claim of ["award", "cannabis cup", "retention", "years", "best ", "licensed", "rated", "trusted"]) {
      expect(stated).not.toContain(claim)
    }
    expect(stated).toContain("flower, vapes")
  })
})

describe("Legal pages", () => {
  it("has a structure for every footer page, each holding counsel placeholders", () => {
    expect(LEGAL_PAGES.map((p) => p.slug)).toEqual(["terms", "privacy", "shipping-returns", "age-policy"])
    for (const page of LEGAL_PAGES) {
      const sections = legalSections(page.slug)
      expect(sections).not.toBeNull()
      expect(sectionsHavePlaceholder(sections!)).toBe(true)
    }
    expect(legalSections("unknown")).toBeNull()
  })

  it("covers the CPRA sections, including Do Not Sell or Share", () => {
    const privacy = legalSections("privacy")!
    const headings = privacy.map((s) => s.heading)
    expect(headings).toEqual(
      expect.arrayContaining([
        "Information we collect",
        "Do Not Sell or Share My Personal Information",
        "Sensitive personal information",
        "Your California privacy rights",
        "How to make a request",
      ])
    )
    expect(privacy.map((s) => s.id)).toContain("do-not-sell-or-share")
  })

  describe("privacy page, per consent mode (generated from the tracking config)", () => {
    const all = { firstPartyCounting: true, fingerprint: true, ga4: true, meta: true, tiktok: true, clarity: true }
    const text = (mode: "off" | "notice" | "opt-out", facts: Partial<typeof all> = all) => {
      const sections = legalSections("privacy", { consentMode: mode, ...all, ...facts })!
      const pick = (id: string) => JSON.stringify(sections.find((s) => s.id === id)!.blocks)
      return { running: pick("running"), dns: pick("do-not-sell-or-share"), sections }
    }

    it("opt-out: names exactly what stops and what continues", () => {
      const { running, dns } = text("opt-out")
      expect(running).toContain("Global Privacy Control")
      expect(running).toContain("stops Google Analytics, Meta Pixel, TikTok Pixel and the device identifier")
      expect(running).toContain("First-party counting of visits and pages and Microsoft Clarity session recording (inputs masked) continue")
      expect(dns).toContain("Global Privacy Control signal")
    })

    it("opt-out: names only what is switched on", () => {
      const { running } = text("opt-out", { ga4: false, tiktok: false, clarity: false, fingerprint: false })
      expect(running).toContain("stops Meta Pixel.")
      expect(running).not.toContain("Google Analytics, ")
      expect(running).toContain("First-party counting of visits and pages continues")
      expect(running).not.toMatch(/stops[^.]*Clarity/)
    })

    it("off and notice: NO Global Privacy Control promise anywhere, only a counsel placeholder", () => {
      for (const mode of ["off", "notice"] as const) {
        const { sections } = text(mode)
        const whole = JSON.stringify(sections.filter((s) => ["running", "do-not-sell-or-share"].includes(s.id)).flatMap((s) => s.blocks.filter((b) => b.kind !== "placeholder")))
        expect(whole).not.toMatch(/Global Privacy Control|opt-out choice|stops|footer/)
        const dns = sections.find((s) => s.id === "do-not-sell-or-share")!
        expect(dns.blocks.some((b) => b.kind === "placeholder" && /does not currently act on a Global Privacy Control/.test(b.note))).toBe(true)
      }
      expect(text("off").running).toContain("No consent banner is shown")
      expect(text("notice").running).toContain("A notice explains what is collected")
    })

    it("with no facts at all, reads like the code default (opt-out), never like off", () => {
      const sections = legalSections("privacy")!
      const whole = JSON.stringify(sections.find((s) => s.id === "running")!.blocks)
      expect(whole).toContain("Global Privacy Control")
      expect(whole).not.toContain("No consent banner is shown")
    })

    it("says nothing is on when nothing is", () => {
      const { running } = text("off", { firstPartyCounting: false, fingerprint: false, ga4: false, meta: false, tiktok: false, clarity: false })
      expect(running).toContain("no analytics")
    })
  })

  it("invents no legal sentence: every non-fact body is a placeholder", () => {
    for (const page of LEGAL_PAGES) {
      for (const section of legalSections(page.slug)!) {
        const prose = section.blocks.filter((b) => b.kind === "p")
        // prose blocks are the few system facts; each section must still carry a placeholder or be a pure fact section
        if (!hasPlaceholder(section.blocks)) expect(prose.length).toBeGreaterThan(0)
      }
    }
  })
})
