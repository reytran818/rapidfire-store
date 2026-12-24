/* eslint-disable @typescript-eslint/no-explicit-any -- tests read loosely typed JSON-LD and metadata objects */
import { breadcrumbLd, faqLd, jsonLdString, organizationLd, productLd, websiteLd } from "../json-ld"
import { priceDisplay } from "../../util/price-display"

const ORIGIN = "https://shop.example.com"

// A variant exactly as the catalog builds it: price = calculated_amount (the charged price).
const variantFrom = (id: string, label: string, calculated: number, original: number | null, purchasable = true) => {
  const d = priceDisplay({ calculated_amount: calculated, original_amount: original })!
  return { id, label, price: d.price, purchasable }
}

const base = {
  path: "/us/products/blue-dream",
  name: "Blue Dream",
  description: "Sativa flower.",
  images: ["https://cdn.example.com/a.jpg"],
  brand: "Sample Brand",
  category: "Flower",
  currency: "usd",
  origin: ORIGIN,
}

describe("productLd", () => {
  it("prices every offer at the CHARGED (calculated) price, never the regular price", () => {
    const sale = variantFrom("v1", "3.5 g", 25, 40)
    const regular = variantFrom("v2", "7 g", 70, 70)
    const ld = productLd({ ...base, variants: [sale, regular] }) as any
    expect(ld["@type"]).toBe("Product")
    expect(ld.offers).toHaveLength(2)
    expect(ld.offers[0].price).toBe("25.00")
    expect(ld.offers[0].price).not.toBe("40.00")
    expect(ld.offers[1].price).toBe("70.00")
    expect(ld.offers[0].priceCurrency).toBe("USD")
    expect(JSON.stringify(ld)).not.toContain("40")
  })

  it("uses a single Offer object for one size, with availability from purchasability", () => {
    const ld = productLd({ ...base, variants: [variantFrom("v1", "1 g", 18.5, null, false)] }) as any
    expect(Array.isArray(ld.offers)).toBe(false)
    expect(ld.offers.price).toBe("18.50")
    expect(ld.offers.availability).toBe("https://schema.org/OutOfStock")
    expect(productLd({ ...base, variants: [variantFrom("v1", "1 g", 10, null, true)] })).toMatchObject({
      offers: { availability: "https://schema.org/InStock" },
    })
  })

  it("links each size's offer to its variant and the product to its absolute URL", () => {
    const ld = productLd({ ...base, variants: [variantFrom("v1", "a", 1, null), variantFrom("v2", "b", 2, null)] }) as any
    expect(ld.url).toBe(`${ORIGIN}/us/products/blue-dream`)
    expect(ld.offers[1].url).toBe(`${ORIGIN}/us/products/blue-dream?v_id=v2`)
  })

  it("has NO rating or review without approved reviews", () => {
    for (const reviews of [undefined, null, { count: 0, average: null, items: [] }]) {
      const ld = productLd({ ...base, variants: [variantFrom("v1", "a", 1, null)], reviews }) as any
      expect(ld.aggregateRating).toBeUndefined()
      expect(ld.review).toBeUndefined()
    }
  })

  it("adds AggregateRating and Review from approved reviews (first name and last initial only)", () => {
    const items = [
      { rating: 5, title: "Sealed jar", body: "Label matched the listing.", display_name: "Alex R.", created_at: "2026-10-01T10:00:00.000Z" },
      { rating: 4, title: null, body: "Arrived tidy.", display_name: "Sam T.", created_at: "2026-10-02T10:00:00.000Z" },
    ]
    const ld = productLd({ ...base, variants: [variantFrom("v1", "a", 1, null)], reviews: { count: 2, average: 4.5, items } }) as any
    expect(ld.aggregateRating).toEqual({ "@type": "AggregateRating", ratingValue: 4.5, reviewCount: 2, bestRating: 5, worstRating: 1 })
    expect(ld.review).toHaveLength(2)
    expect(ld.review[0]).toMatchObject({ author: { name: "Alex R." }, datePublished: "2026-10-01", reviewRating: { ratingValue: 5 } })
    expect(ld.review[1].name).toBeUndefined()
  })

  it("omits offers when no size has a price, and never invents fields", () => {
    const ld = productLd({ ...base, description: null, brand: null, category: null, images: [], variants: [] }) as any
    expect(ld.offers).toBeUndefined()
    expect(ld.description).toBeUndefined()
    expect(ld.brand).toBeUndefined()
    expect(ld.image).toBeUndefined()
    expect(ld.gtin).toBeUndefined()
    expect(ld.aggregateRating).toBeUndefined()
  })
})

describe("other JSON-LD", () => {
  it("builds Organization and WebSite without a licence, address or hours", () => {
    const org = organizationLd({ origin: ORIGIN, contact: { telephone: "+14155550100", email: null } }) as any
    expect(org["@type"]).toBe("Organization")
    expect(org.logo).toBe(`${ORIGIN}/pwa/apple-touch-icon.png`)
    expect(org.contactPoint[0]).toEqual({ "@type": "ContactPoint", contactType: "customer support", telephone: "+14155550100" })
    expect(org.address).toBeUndefined()
    expect(organizationLd({ origin: ORIGIN }).contactPoint).toBeUndefined()
    expect(websiteLd({ origin: ORIGIN })).toMatchObject({ "@type": "WebSite", url: ORIGIN })
  })

  it("builds an ordered BreadcrumbList with absolute URLs", () => {
    const ld = breadcrumbLd([{ name: "Menu", path: "/us" }, { name: "Flower", path: "/us/categories/flower" }], ORIGIN) as any
    expect(ld.itemListElement.map((i: any) => [i.position, i.item])).toEqual([
      [1, `${ORIGIN}/us`],
      [2, `${ORIGIN}/us/categories/flower`],
    ])
  })

  it("builds FAQPage only from answered questions", () => {
    expect(faqLd([])).toBeNull()
    expect(faqLd([{ question: "Q?", answer: "  " }])).toBeNull()
    const ld = faqLd([{ question: "Who can order?", answer: "Adults 21 and older." }]) as any
    expect(ld.mainEntity[0]).toEqual({ "@type": "Question", name: "Who can order?", acceptedAnswer: { "@type": "Answer", text: "Adults 21 and older." } })
  })

  it("serialises safely inside a script element", () => {
    const out = jsonLdString({ a: "</script><script>alert(1)</script>", b: "line sep" })
    expect(out).not.toContain("</script>")
    expect(out).not.toContain("<")
    expect(JSON.parse(out).a).toBe("</script><script>alert(1)</script>")
  })
})
