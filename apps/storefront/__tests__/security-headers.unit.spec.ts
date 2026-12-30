const { buildCsp, cspDirectives, cspMode, securityHeaders } = require("../security-headers")

const prod = {
  NODE_ENV: "production",
  NEXT_PUBLIC_MEDUSA_BACKEND_URL: "https://api.example.com",
  NEXT_PUBLIC_BASE_URL: "https://shop.example.com",
  MEDUSA_CLOUD_S3_HOSTNAME: "media.example.com",
}

const names = (headers: { key: string }[]) => headers.map((h) => h.key)
const find = (headers: { key: string; value: string }[], key: string) => headers.find((h) => h.key === key)?.value

describe("CSP mode", () => {
  it("is report-only in production and off in development by default", () => {
    expect(cspMode({ NODE_ENV: "production" })).toBe("report-only")
    expect(cspMode({ NODE_ENV: "development" })).toBe("off")
  })
  it("can be switched with CSP_MODE; junk falls back to the default", () => {
    expect(cspMode({ NODE_ENV: "production", CSP_MODE: "enforce" })).toBe("enforce")
    expect(cspMode({ NODE_ENV: "production", CSP_MODE: "OFF" })).toBe("off")
    expect(cspMode({ NODE_ENV: "production", CSP_MODE: "banana" })).toBe("report-only")
  })
})

describe("CSP policy", () => {
  const csp = buildCsp(prod)

  it("allows only what is in use: self, the backend and the image hosts", () => {
    const d = cspDirectives(prod)
    expect(d["default-src"]).toEqual(["'self'"])
    expect(d["connect-src"]).toEqual(["'self'", "https://api.example.com"])
    expect(d["img-src"]).toEqual(expect.arrayContaining(["'self'", "data:", "blob:", "https://api.example.com", "https://media.example.com", "https://cdn.rapidfirenow.com"]))
    expect(d["script-src"]).toEqual(["'self'", "'unsafe-inline'"])
    expect(d["frame-ancestors"]).toEqual(["'none'"])
    expect(d["frame-src"]).toEqual(["'none'"])
    expect(d["object-src"]).toEqual(["'none'"])
    expect(d["base-uri"]).toEqual(["'self'"])
  })

  it("never allows eval in production, and allows it (plus websockets) only in development", () => {
    expect(csp).not.toContain("unsafe-eval")
    expect(cspDirectives({ ...prod, NODE_ENV: "development" })["script-src"]).toContain("'unsafe-eval'")
    expect(cspDirectives({ ...prod, NODE_ENV: "development" })["connect-src"]).toContain("ws:")
  })

  it("adds NO pixel host when no pixel id is set", () => {
    for (const host of ["googletagmanager", "google-analytics", "facebook", "tiktok", "clarity", "bing"]) {
      expect(csp).not.toContain(host)
    }
  })

  it("adds a pixel's hosts only when TRACKING_ENABLED=true and that pixel's id is set (and valid)", () => {
    const on = { ...prod, TRACKING_ENABLED: "true" }
    const ga = buildCsp({ ...on, NEXT_PUBLIC_GA4_ID: "G-ABCD1234" })
    expect(ga).toContain("https://www.googletagmanager.com")
    expect(ga).not.toContain("facebook")
    const clarity = buildCsp({ ...on, NEXT_PUBLIC_CLARITY_ID: "abcdef12" })
    expect(clarity).toContain("https://www.clarity.ms")
    expect(clarity).not.toContain("googletagmanager")
    const meta = buildCsp({ ...on, NEXT_PUBLIC_META_PIXEL_ID: "1234567890" })
    expect(meta).toContain("https://connect.facebook.net")
    const tiktok = buildCsp({ ...on, NEXT_PUBLIC_TIKTOK_PIXEL_ID: "ABCDEFGH12" })
    expect(tiktok).toContain("https://analytics.tiktok.com")
    // a malformed id is ignored exactly like the tracking config ignores it
    expect(buildCsp({ ...on, NEXT_PUBLIC_GA4_ID: "not-an-id", NEXT_PUBLIC_META_PIXEL_ID: "abc" })).not.toMatch(/googletagmanager|facebook/)
  })

  it("adds NO pixel host while tracking is off, whatever ids are set (the same rule the pixels follow)", () => {
    const ids = { NEXT_PUBLIC_GA4_ID: "G-ABCD1234", NEXT_PUBLIC_META_PIXEL_ID: "1234567890", NEXT_PUBLIC_TIKTOK_PIXEL_ID: "ABCDEFGH12", NEXT_PUBLIC_CLARITY_ID: "abcdef12" }
    for (const TRACKING_ENABLED of [undefined, "", "false", "yes"]) {
      const csp = buildCsp({ ...prod, ...ids, TRACKING_ENABLED })
      expect(csp).not.toMatch(/googletagmanager|google-analytics|facebook|tiktok|clarity|bing/)
    }
    // the public spelling switches tracking on too, as the tracking config reads it
    expect(buildCsp({ ...prod, ...ids, NEXT_PUBLIC_TRACKING_ENABLED: "true" })).toContain("https://www.clarity.ms")
  })

  it("lists the OctoSwitch hosted checkout only as a form-action target", () => {
    const d = cspDirectives({ ...prod, OCTOPAY_HOSTED_ORIGIN: "https://pay.example.net/some/path" })
    expect(d["form-action"]).toEqual(["'self'", "https://pay.example.net"])
    expect(d["connect-src"]).not.toContain("https://pay.example.net")
    expect(cspDirectives(prod)["form-action"]).toEqual(["'self'"])
  })

  it("drops malformed extra hosts instead of widening the policy", () => {
    const d = cspDirectives({ ...prod, CSP_IMG_HOSTS: "img.good.test, javascript:alert(1), *, 'unsafe-inline'", CSP_CONNECT_HOSTS: "bad host;script-src *" })
    expect(d["img-src"]).toContain("https://img.good.test")
    expect(d["img-src"].join(" ")).not.toMatch(/javascript|unsafe-inline| \* /)
    expect(d["connect-src"]).toEqual(["'self'", "https://api.example.com"])
  })

  it("reports to /api/csp-report and upgrades insecure requests only on an https site, once the policy is enforced", () => {
    expect(csp).toContain("report-uri /api/csp-report")
    expect(csp).not.toContain("upgrade-insecure-requests")
    const enforced = { ...prod, CSP_MODE: "enforce" }
    expect(buildCsp(enforced)).toContain("upgrade-insecure-requests")
    expect(buildCsp({ ...enforced, NEXT_PUBLIC_BASE_URL: "http://localhost:8000" })).not.toContain("upgrade-insecure-requests")
  })
})

describe("security headers", () => {
  it("always sends HSTS, nosniff, referrer policy, permissions policy, COOP and frame protection", () => {
    const h = securityHeaders({ NODE_ENV: "development" })
    expect(names(h)).toEqual(
      expect.arrayContaining([
        "Strict-Transport-Security",
        "X-Content-Type-Options",
        "Referrer-Policy",
        "Permissions-Policy",
        "Cross-Origin-Opener-Policy",
        "X-Frame-Options",
      ])
    )
    expect(find(h, "X-Content-Type-Options")).toBe("nosniff")
    expect(find(h, "Referrer-Policy")).toBe("strict-origin-when-cross-origin")
    expect(find(h, "X-Frame-Options")).toBe("DENY")
    expect(find(h, "Permissions-Policy")).toMatch(/camera=\(\).*geolocation=\(\)/)
  })

  it("names only features that Chrome 159 still knows (browsing-topics and interest-cohort made it log an error on every page)", () => {
    const features = find(securityHeaders({ NODE_ENV: "development" }), "Permissions-Policy")!
      .split(",").map(part => part.trim().split("=")[0])
    expect(features).not.toContain("browsing-topics")
    expect(features).not.toContain("interest-cohort")
    // Every remaining feature stays switched off for everyone.
    for (const part of find(securityHeaders({ NODE_ENV: "development" }), "Permissions-Policy")!.split(",")) {
      expect(part.trim()).toMatch(/^[a-z-]+=\(\)$/)
    }
  })

  it("sends the CSP as report-only, enforcing, or not at all, by mode", () => {
    expect(names(securityHeaders(prod))).toContain("Content-Security-Policy-Report-Only")
    expect(names(securityHeaders(prod))).not.toContain("Content-Security-Policy")
    const enforce = securityHeaders({ ...prod, CSP_MODE: "enforce" })
    expect(names(enforce)).toContain("Content-Security-Policy")
    expect(names(enforce)).not.toContain("Content-Security-Policy-Report-Only")
    expect(names(securityHeaders({ ...prod, CSP_MODE: "off" })).join(" ")).not.toMatch(/Content-Security/)
  })
})
