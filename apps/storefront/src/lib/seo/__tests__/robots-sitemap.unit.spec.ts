/* eslint-disable @typescript-eslint/no-explicit-any -- tests read loosely typed JSON-LD and metadata objects */
import { readdirSync } from "node:fs"
import { join } from "node:path"
import { pageMetadata, metaDescription } from "../metadata"
import { buildRobots } from "../robots"
import { absoluteUrl, PRIVATE_SEGMENTS, defaultCountry, siteOrigin } from "../site"
import { buildSitemap } from "../sitemap"

jest.mock("@lib/data/social-auth", () => ({ getEnabledSocialProviders: jest.fn(), getPendingLinkNotice: jest.fn() }))
jest.mock("@modules/account/templates/login-template", () => () => null)

const ORIGIN = "https://shop.example.com"

describe("robots", () => {
  it("keeps public folders apart from private pages, whose addresses are redirected before any file is served", () => {
    const folders = readdirSync(join(__dirname, "../../../../public"))
    expect(folders.filter((name) => (PRIVATE_SEGMENTS as readonly string[]).includes(name))).toEqual([])
  })

  const robots = buildRobots(ORIGIN)
  const rule = robots.rules[0]

  it("allows the catalog and points at the sitemap", () => {
    expect(rule.userAgent).toBe("*")
    expect(rule.allow).toEqual(["/"])
    expect(robots.sitemap).toBe(`${ORIGIN}/sitemap.xml`)
  })

  it("disallows every private route under any country, and the API", () => {
    for (const segment of PRIVATE_SEGMENTS) {
      expect(rule.disallow).toEqual(expect.arrayContaining([`/*/${segment}$`, `/*/${segment}/`, `/*/${segment}?`]))
    }
    for (const s of ["account", "cart", "checkout", "order", "octopay", "search", "verify-account", "unsubscribe"]) {
      expect(rule.disallow).toContain(`/*/${s}$`)
    }
    expect(rule.disallow).toContain("/api/")
  })

  it("does not disallow catalog or content paths", () => {
    const blocked = rule.disallow.join(" ")
    for (const open of ["/products", "/categories", "/brands", "/store", "/about", "/help", "/legal"]) {
      expect(blocked).not.toContain(open)
    }
    // no bare prefix: "/*/cart" alone would also block /us/cartridges, "/*/order" /us/orders-guide
    for (const bare of rule.disallow.filter((d) => d.startsWith("/*/"))) {
      expect(/[$/?]$/.test(bare)).toBe(true)
    }
  })
})

describe("sitemap", () => {
  const entries = buildSitemap({
    country: "us",
    origin: ORIGIN,
    products: [{ handle: "blue-dream" }, { handle: "gummies-10mg" }],
    brands: [{ slug: "sample-brand" }],
    categories: [{ handle: "flower", tiers: [{ slug: "aaa" }, { slug: "aaaa" }] }, { handle: "vapes", tiers: [] }],
    contentPaths: ["/help"],
  })
  const urls = entries.map((e) => e.url)

  it("lists home, store, brands, categories, products and ready content pages", () => {
    expect(urls).toEqual(
      expect.arrayContaining([
        `${ORIGIN}/us`,
        `${ORIGIN}/us/store`,
        `${ORIGIN}/us/brands`,
        `${ORIGIN}/us/brands/sample-brand`,
        `${ORIGIN}/us/categories/flower`,
        `${ORIGIN}/us/products/blue-dream`,
        `${ORIGIN}/us/help`,
      ])
    )
  })

  it("lists no ?tier= pages: the static category page canonicalises every filter to itself", () => {
    expect(urls.join("\n")).not.toContain("tier=")
  })

  it("never lists a private route or a page that is not ready", () => {
    const text = urls.join("\n")
    for (const s of PRIVATE_SEGMENTS) expect(text).not.toContain(`/us/${s}`)
    expect(text).not.toContain("/about")
    expect(text).not.toContain("/legal/")
    expect(new Set(urls).size).toBe(urls.length)
  })
})

describe("site helpers and page metadata", () => {
  it("normalises the origin and country from the environment", () => {
    expect(siteOrigin({ NEXT_PUBLIC_BASE_URL: "https://x.test///" })).toBe("https://x.test")
    expect(siteOrigin({})).toBe("https://localhost:8000")
    expect(defaultCountry({ NEXT_PUBLIC_DEFAULT_REGION: "US" })).toBe("us")
    expect(defaultCountry({ NEXT_PUBLIC_DEFAULT_REGION: "nonsense" })).toBe("us")
    expect(absoluteUrl("us/store", ORIGIN)).toBe(`${ORIGIN}/us/store`)
  })

  it("gives a page canonical, Open Graph and Twitter tags", () => {
    const m = pageMetadata({ title: "Blue Dream", description: "A product.", path: "/us/products/blue-dream", image: "https://cdn.example.com/a.jpg", origin: ORIGIN }) as any
    expect(m.title).toBe("Blue Dream")
    expect(m.alternates.canonical).toBe(`${ORIGIN}/us/products/blue-dream`)
    expect(m.openGraph).toMatchObject({ url: `${ORIGIN}/us/products/blue-dream`, title: "Blue Dream | Rapid Fire", images: [{ url: "https://cdn.example.com/a.jpg" }] })
    expect(m.twitter).toMatchObject({ card: "summary_large_image", images: ["https://cdn.example.com/a.jpg"] })
    expect(m.robots).toBeUndefined()
  })

  it("marks noindex pages and supplies the default image when none is given", () => {
    const m = pageMetadata({ title: "Search", description: "d", path: "/us/search", noindex: true, origin: ORIGIN }) as any
    expect(m.robots).toEqual({ index: false, follow: false })
    expect(m.openGraph.images).toEqual([{ url: `${ORIGIN}/opengraph-image.jpg` }])
    const home = pageMetadata({ absoluteTitle: "Rapid Fire | Premium cannabis, delivered", description: "d", path: "/us", origin: ORIGIN }) as any
    expect(home.title).toEqual({ absolute: "Rapid Fire | Premium cannabis, delivered" })
  })

  it("keeps descriptions within 160 characters at a word boundary", () => {
    const d = metaDescription("word ".repeat(80))
    expect(d.length).toBeLessThanOrEqual(160)
    expect(d.endsWith(".")).toBe(true)
  })
})

it("shares the branded title with the parallel sign-in slot", async () => {
  const { pageTitle } = await import("../metadata")
  expect(pageTitle("Sign in")).toBe("Sign in | Rapid Fire")
  const { metadata } = await import("../../../app/[countryCode]/(main)/account/(portal)/@login/page")
  expect(metadata.title).toEqual({ absolute: "Sign in | Rapid Fire" })
})
