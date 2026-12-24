import { canonicalHostname, matchOldSiteRedirect } from "../matcher"

const map = { "/": "/us", "/lobby": "/us", "/lobby/products/old": "/us/products/current", "/lobby/category/flower": "/us/categories/flower", "/lobby/brands": "/us/brands", "/lobby/brands?id=brand-a": "/us/brands/brand-a" }
const match = (path: string, host?: string, canonicalHost?: string) => matchOldSiteRedirect(new URL(path, "http://localhost:12011"), map, host ?? "localhost:12011", canonicalHost)

it("keeps campaign tags and category tiers, consumes brand id and drops retired state", () => {
  expect(match("/lobby/category/flower?tier=aaa&utm_source=test&fbclid=old&token=secret")).toBe("/us/categories/flower?tier=aaa&utm_source=test")
  expect(match("/lobby/brands?utm_campaign=test&id=brand-a&id=unknown")).toBe("/us/brands/brand-a?utm_campaign=test")
  expect(match("/lobby/products/old?tier=aaa&utm_medium=link")).toBe("/us/products/current?utm_medium=link")
})

it("uses safe fallbacks for unknown products, brands, categories and retired pages", () => {
  expect(match("/lobby/products/gone")).toBe("/us/store")
  expect(match("/lobby/category/gone")).toBe("/us/store")
  expect(match("/lobby/brands?id=gone")).toBe("/us/brands")
  expect(match("/lobby/membership")).toBe("/us")
  expect(match("/lobby/strain-finder")).toBe("/us/store")
})

it("combines a different Host and old path into one HTTPS redirect, default off", () => {
  expect(match("/lobby/products/old?utm_source=test", "old.example.com", "shop.example.com")).toBe("https://shop.example.com/us/products/current?utm_source=test")
  expect(match("/us/cart?token=preserved", "old.example.com", "shop.example.com")).toBeNull()
  expect(match("/us", "old.example.com")).toBeNull()
  expect(match("/us", "SHOP.EXAMPLE.COM:443", "shop.example.com")).toBeNull()
  expect(match("/api/status", "old.example.com", "shop.example.com")).toBeNull()
})

it("matches trailing slashes, case and encoded slugs without redirect chains", () => {
  expect(match("/lobby/products/old/")).toBe("/us/products/current")
  expect(match("/lobby/products/%6Fld")).toBe("/us/products/current")
  expect(match("/LOBBY/products/OLD")).toBe("/us/products/current")
  expect(match("/us/products/current")).toBeNull()
  expect(match("/lobbyist")).toBeNull()
  expect(match("/lobby/products/%ZZ")).toBeNull()
})

it("rejects unsafe map targets, loops and invalid canonical hosts", () => {
  for (const target of ["//evil.example.com", "/lobby", "/us/../lobby", "/us?token=bad"]) {
    expect(() => matchOldSiteRedirect(new URL("http://localhost:12011/lobby"), { "/lobby": target }, "localhost:12011")).toThrow()
  }
  for (const host of ["https://shop.example.com", "shop.example.com/path", "user@shop.example.com", "shop.example.com:1234"]) expect(() => match("/us", "old.example.com", host)).toThrow()
})

it.each(["evil.example.com", "evil.example.com:443", "user@evil.example.com", "//evil.example.com", "evil.example.com/path", "evil.example.com,shop.example.com", "[::1]:12051", "127.0.0.1:12051"])("never reflects untrusted Host %s into a Location", (host) => {
  expect(matchOldSiteRedirect(new URL("https://shop.example.com/lobby?utm_source=test"), map, host)).toBe("/us?utm_source=test")
  expect(matchOldSiteRedirect(new URL("https://shop.example.com/lobby"), map, host, "shop.example.com")).toBe("https://shop.example.com/us")
})

it.each(["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])("does not redirect %s requests even on legacy or noncanonical paths", (method) => {
  for (const path of ["/lobby", "/store", "/api/email/unsubscribe?t=test-token", "/us/account", "/us/checkout"]) {
    expect(matchOldSiteRedirect(new URL(path, "https://old.example.com"), map, "old.example.com", "shop.example.com", { method, countryCode: "us" })).toBeNull()
  }
})

it.each(["/api/email/unsubscribe?t=test-token", "/%61pi/status", "/account", "/us/account/auth/google/callback", "/us/cart/recover", "/checkout", "/us/checkout", "/us/order/id/confirmed", "/us/octopay/return", "/us/email/confirm", "/us/unsubscribe", "/us/verify-account", "/_next/image", "/assets/logo.svg"])("excludes private and asset path %s before host matching", (path) => {
  for (const method of ["GET", "HEAD"]) {
    expect(matchOldSiteRedirect(new URL(path, "https://old.example.com"), map, "old.example.com", "shop.example.com", { method, countryCode: "us" })).toBeNull()
  }
})

it.each(["GET", "HEAD"])("combines host and selected country in one permanent destination for %s", (method) => {
  const destination = matchOldSiteRedirect(new URL("https://old.example.com/store?sort=price"), map, "old.example.com", "shop.example.com", { method, countryCode: "us" })
  expect(destination).toBe("https://shop.example.com/us/store?sort=price")
  expect(matchOldSiteRedirect(new URL(destination!), map, "shop.example.com", "shop.example.com", { method, countryCode: "us" })).toBeNull()
  expect(matchOldSiteRedirect(new URL("https://old.example.com/us/store"), map, "old.example.com", "shop.example.com", { method, countryCode: "us" })).toBe("https://shop.example.com/us/store")
})


it.each(["127.1", "0177.0.0.1", "0x7f.1", " SHOP.EXAMPLE.COM "])("normalizes accepted canonical host %s to a stable destination", (configured) => {
  const canonical = canonicalHostname(configured)
  expect(canonical).toBe(new URL(`https://${configured.trim()}`).hostname)
  for (const path of ["/store?sort=price", "/us/store", "/lobby/products/old"]) {
    const destination = matchOldSiteRedirect(new URL(path, "https://old.example.com"), map, "old.example.com", configured, { countryCode: "us" })!
    const followed = new URL(destination)
    expect(matchOldSiteRedirect(followed, map, followed.host, configured, { countryCode: "us" })).toBeNull()
  }
})

it.each(["2130706433.0", "999.1", "1.2.3.999", "a".repeat(64) + ".example.com"])("rejects unusable canonical hostname %s", (configured) => {
  expect(() => canonicalHostname(configured)).toThrow("CANONICAL_HOST")
})


it.each(["/searchlight", "/us/cartridges", "/us/products/search", "/us/categories/accounting"])("keeps public segment boundaries intact for %s", (path) => {
  const destination = matchOldSiteRedirect(new URL(path, "https://old.example.com"), map, "old.example.com", "shop.example.com", { countryCode: "us" })
  expect(destination).toBe(`https://shop.example.com${path.startsWith("/us/") ? path : `/us${path}`}`)
})


it.each(["GET", "HEAD"])("resolves every public collection form directly to the store for %s", (method) => {
  const paths = ["example", "example.v2", "example%2ev2", "example%2Ev2", "example.svg", "%65xample.v2"].flatMap((handle) =>
    ["/collections/", "/us/collections/", "/US/collections/", "/usa/collections/", "/123/collections/", "/us-west/collections/", "/u.s.a/collections/", "/usa%2Fwest/collections/", "/usa%5Cwest/collections/"].flatMap((prefix) =>
      ["", "/"].map((suffix) => `${prefix}${handle}${suffix}`)))
  for (const path of paths) {
    for (const host of ["old.example.com", "shop.example.com"]) {
      const destination = matchOldSiteRedirect(new URL(`${path}?utm_source=test&sort=price&tier=aaa`, `https://${host}`), map, host, "shop.example.com", { method, countryCode: "us" })
      expect(destination).toBe("https://shop.example.com/us/store?utm_source=test")
      expect(matchOldSiteRedirect(new URL(destination!), map, "shop.example.com", "shop.example.com", { method, countryCode: "us" })).toBeNull()
    }
    expect(matchOldSiteRedirect(new URL(path, "http://localhost:12011"), map, "evil.example.com", undefined, { method, countryCode: "us" })).toBe("/us/store")
  }
  expect(matchOldSiteRedirect(new URL("https://old.example.com/ca/collections/example"), map, "old.example.com", "shop.example.com", { method, countryCode: "ca" })).toBe("https://shop.example.com/ca/store")
})

it("resolves collection fallback targets in the legacy map before emitting a redirect", () => {
  expect(matchOldSiteRedirect(new URL("https://old.example.com/lobby/collection/example"), { "/lobby/collection/example": "/us/collections/example" }, "old.example.com", "shop.example.com")).toBe("https://shop.example.com/us/store")
})

it.each(["GET", "HEAD"])("resolves legacy collection %s before country selection", (method) => {
  for (const path of ["/collections/example", "/us/collections/example.svg", "/usa%5Cwest/collections/example.v2/", "/usa%5Cwest/collections/example%252Fv2.svg", "/usa%5Cwest/collections/example%2ev2", "/usa%2Fwest/collections/example%2Fv2.svg"]) {
    for (const canonical of [undefined, "shop.example.com"]) {
      expect(matchOldSiteRedirect(new URL(`${path}?utm_source=test&token=discarded`, "https://old.example.com"), map, "old.example.com", canonical, { method }))
        .toBe(`${canonical ? "https://shop.example.com" : ""}/us/store?utm_source=test`)
    }
  }
})

it.each(["GET", "HEAD"])("resolves encoded-separator collection handles in one hop for %s", (method) => {
  for (const handle of ["example%2Fv2", "example%2fv2.svg", "example%2Fv2%2Esvg", "%2Fexample", "example%2F", "example%2Fv2%2Fv3.svg", "example%5Cv2.svg", "example%252Fv2.svg"]) {
    for (const prefix of ["/collections/", "/us/collections/", "/US/collections/", "/us/%63ollections/", "/usa/collections/", "/123/collections/", "/us-west/collections/", "/u.s.a/collections/", "/usa%2Fwest/collections/", "/usa%5Cwest/collections/", "/usa/%63ollections/", "/%75sa/collections/"]) {
      for (const suffix of ["", "/"]) {
        for (const canonical of [undefined, "shop.example.com"]) {
          const destination = matchOldSiteRedirect(new URL(`${prefix}${handle}${suffix}?utm_source=test&sort=price`, "https://old.example.com"), map, "old.example.com", canonical, { method, countryCode: "us" })
          expect(destination).toBe(`${canonical ? "https://shop.example.com" : ""}/us/store?utm_source=test`)
        }
      }
    }
  }
})


it.each(["GET", "HEAD"])("matches unconstrained country segments at collection route boundaries for %s", (method) => {
  for (const prefix of ["usa", "123", "us-west", "u.s.a", "usa%2Fwest", "usa%5Cwest"]) {
    for (const handle of ["example.v2", "example%2Fv2.svg"]) {
      const destination = matchOldSiteRedirect(new URL(`/${prefix}/collections/${handle}`, "https://old.example.com"), map, "old.example.com", "shop.example.com", { method, countryCode: "us" })
      expect(destination).toBe("https://shop.example.com/us/store")
    }
  }
})


it.each([...jest.requireActual("../../seo/site").PRIVATE_SEGMENTS, "orders", "cashapp", "crypto"])("excludes private %s after encoded-separator country parameters", (section) => {
  for (const country of ["usa%2Fwest", "usa%2fwest", "usa%5Cwest", "usa%5cwest", "usa%2Fwest%5Cnorth", "%2Fusa%2Fwest", "123%2Fwest", "us-west%5Cnorth"]) {
    for (const route of [section, section.toUpperCase(), `%${section.charCodeAt(0).toString(16)}${section.slice(1)}`]) {
      for (const suffix of ["", "/", "/nested", "%2Fnested", "%5Cnested"]) {
        for (const method of ["GET", "HEAD"]) {
          for (const host of ["old.example.com", "shop.example.com"]) {
            const url = new URL(`/${country}/${route}${suffix}?q=private-text`, `https://${host}`)
            expect(matchOldSiteRedirect(url, map, host, "shop.example.com", { method, countryCode: "us" })).toBeNull()
          }
        }
      }
    }
  }
})
