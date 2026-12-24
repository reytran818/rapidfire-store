import {
  buildTrackingUrl,
  carrierFromUrl,
  detectCarrier,
  normalizeTrackingNumber,
  resolveTracking,
  safeHttpsUrl,
  validateTrackingNumber,
} from "../carriers"
import { publicTracking } from "../../../api/store/orders/[id]/tracking/route"
import { buildCustomerTracking } from "../customer-tracking"

describe("tracking links", () => {
  it("builds each carrier's public tracking page with the number URL-encoded", () => {
    expect(buildTrackingUrl("usps", "9400 1112 0108 0000 0000 00")).toBe(
      "https://tools.usps.com/go/TrackConfirmAction?tLabels=9400111201080000000000"
    )
    expect(buildTrackingUrl("ups", "1z999aa10123456784")).toBe("https://www.ups.com/track?tracknum=1Z999AA10123456784")
    expect(buildTrackingUrl("fedex", "123456789012")).toBe("https://www.fedex.com/fedextrack/?trknbr=123456789012")
    expect(buildTrackingUrl("dhl", "1234567890")).toBe("https://www.dhl.com/us-en/home/tracking.html?tracking-id=1234567890")
    expect(buildTrackingUrl("ontrac", "C11111111111111")).toBe("https://www.ontrac.com/tracking?number=C11111111111111")
    expect(buildTrackingUrl("other", "AB123456")).toBe("https://t.17track.net/en#nums=AB123456")
  })

  it("every built link is https and cannot be broken out of by the number", () => {
    for (const c of ["usps", "ups", "fedex", "dhl", "ontrac", "other"] as const) {
      const url = buildTrackingUrl(c, "1Z999AA1&x=<script>")
      expect(url.startsWith("https://")).toBe(true)
      expect(url).not.toMatch(/[<>"' ]/)
    }
  })

  it("normalises spaces, dashes and case", () => {
    expect(normalizeTrackingNumber(" 1z 999-aa1 ")).toBe("1Z999AA1")
  })

  it("guesses the carrier from the format", () => {
    expect(detectCarrier("1Z999AA10123456784")).toBe("ups")
    expect(detectCarrier("9400111201080000000000")).toBe("usps")
    expect(detectCarrier("EA123456789US")).toBe("usps")
    expect(detectCarrier("123456789012")).toBe("fedex")
    expect(detectCarrier("123456789012345")).toBe("fedex")
    expect(detectCarrier("1234567890")).toBe("dhl")
    expect(detectCarrier("C11111111111111")).toBe("ontrac")
    expect(detectCarrier("ZZ")).toBeNull()
    expect(detectCarrier("hello world")).toBeNull()
  })

  it("validates lightly against the chosen carrier", () => {
    expect(validateTrackingNumber("ups", "1z999aa10123456784")).toEqual({ ok: true, number: "1Z999AA10123456784" })
    expect(validateTrackingNumber("ups", "123456789012")).toMatchObject({ ok: false })
    expect(validateTrackingNumber("fedex", "12345")).toMatchObject({ ok: false })
    expect(validateTrackingNumber("other", "AB-1234-56")).toEqual({ ok: true, number: "AB123456" })
    expect(validateTrackingNumber("other", "")).toMatchObject({ ok: false })
    expect(validateTrackingNumber("other", "a b$c!")).toMatchObject({ ok: false })
    const bad = validateTrackingNumber("usps", "123")
    expect(bad.ok === false && bad.message).toMatch(/USPS/)
  })

  it("accepts only https links", () => {
    expect(safeHttpsUrl("https://www.ups.com/track?tracknum=1")).toBe("https://www.ups.com/track?tracknum=1")
    for (const bad of ["#", "javascript:alert(1)", "http://x.com", "ftp://x", "", null, undefined, "not a url"]) {
      expect(safeHttpsUrl(bad as string)).toBeNull()
    }
  })

  it("names the carrier behind a link", () => {
    expect(carrierFromUrl("https://www.fedex.com/fedextrack/?trknbr=1")).toBe("fedex")
    expect(carrierFromUrl("https://tools.usps.com/x")).toBe("usps")
    expect(carrierFromUrl("https://evil.example.com/ups.com")).toBeNull()
    expect(carrierFromUrl(null)).toBeNull()
  })

  describe("resolveTracking (what the customer sees)", () => {
    it("keeps a link staff typed", () => {
      const r = resolveTracking({ trackingNumber: "123456789012", trackingUrl: "https://www.fedex.com/fedextrack/?trknbr=123456789012" })
      expect(r).toMatchObject({ url: "https://www.fedex.com/fedextrack/?trknbr=123456789012", carrierLabel: "FedEx", number: "123456789012" })
    })

    it("treats the admin form's '#' placeholder as no link and builds one", () => {
      const r = resolveTracking({ trackingNumber: "1Z999AA10123456784", trackingUrl: "#" })
      expect(r.url).toBe("https://www.ups.com/track?tracknum=1Z999AA10123456784")
      expect(r.carrierLabel).toBe("UPS")
    })

    it("uses the staff-chosen carrier over a guess, and the generic page for an unknown number", () => {
      expect(resolveTracking({ trackingNumber: "123456789012", carrier: "dhl" }).url).toContain("dhl.com")
      const generic = resolveTracking({ trackingNumber: "ABC12345" })
      expect(generic.url).toContain("17track")
      expect(generic.carrierLabel).toBeNull()
    })

    it("shows nothing without a number or a link", () => {
      expect(resolveTracking({})).toEqual({ number: null, url: null, carrier: null, carrierLabel: null })
      expect(resolveTracking({ trackingNumber: "", trackingUrl: "#" }).url).toBeNull()
    })

    it("refuses an unsafe link but still builds one from the number", () => {
      const r = resolveTracking({ trackingNumber: "1Z999AA10123456784", trackingUrl: "javascript:alert(1)" })
      expect(r.url).toMatch(/^https:\/\/www\.ups\.com/)
    })
  })
})


describe("customer tracking derived from shipment labels", () => {
  const label = (tracking_number: string, tracking_url = "") => ({ id: "fulabel_1", tracking_number, tracking_url, label_url: "" })

  it("fills a missing or '#' link and records it for the store API", () => {
    const r = buildCustomerTracking([label("1Z999AA10123456784", "#")], null)
    expect(r.labelsChanged).toBe(true)
    expect(r.labels[0].tracking_url).toBe("https://www.ups.com/track?tracknum=1Z999AA10123456784")
    expect(r.metadata.tracking).toEqual([{ number: "1Z999AA10123456784", url: "https://www.ups.com/track?tracknum=1Z999AA10123456784", carrier: "UPS" }])
    expect(r.metadataChanged).toBe(true)
  })

  it("keeps a good link, and changes nothing when metadata already matches", () => {
    const first = buildCustomerTracking([label("123456789012", "https://www.fedex.com/fedextrack/?trknbr=123456789012")], null)
    expect(first.labelsChanged).toBe(false)
    const again = buildCustomerTracking(first.labels, first.metadata)
    expect(again.labelsChanged).toBe(false)
    expect(again.metadataChanged).toBe(false)
  })

  it("keeps other metadata keys and skips labels with no number and no link", () => {
    const r = buildCustomerTracking([label("")], { note: "keep" })
    expect(r.metadata).toEqual({ note: "keep", tracking: [] })
    expect(r.tracking).toEqual([])
  })
})


describe("the store tracking route returns only allow-listed fields", () => {
  it("drops canceled shipments, non-https links, extra keys and cuts long values", () => {
    const out = publicTracking([
      { canceled_at: null, metadata: { tracking: [{ number: "1Z999AA10123456784", url: "https://www.ups.com/track?tracknum=1Z999AA10123456784", carrier: "UPS", staff: "user_x" } as never, { url: "javascript:alert(1)" }, { url: "http://x.com" }] } },
      { canceled_at: "2026-01-01", metadata: { tracking: [{ url: "https://www.fedex.com/x" }] } },
      { metadata: null },
      { metadata: { tracking: [{ number: "x".repeat(200), url: "https://www.ups.com/a", carrier: "y".repeat(50) }] } },
    ])
    expect(out).toEqual([
      { number: "1Z999AA10123456784", url: "https://www.ups.com/track?tracknum=1Z999AA10123456784", carrier: "UPS" },
      { number: "x".repeat(60), url: "https://www.ups.com/a", carrier: "y".repeat(20) },
    ])
    expect(JSON.stringify(out)).not.toContain("user_x")
    expect(publicTracking(null)).toEqual([])
  })
})
