import { privatePathPatterns, absoluteUrl, siteOrigin } from "./site"

// robots.txt content. The catalog is allowed. Personal and payment routes and the API are disallowed (and also
// noindex through metadata and X-Robots-Tag, because a disallowed URL linked from elsewhere can still be listed).
// The age gate is a client-side overlay: the page text is in the HTML, so age-gated content stays indexable.

export type RobotsRules = {
  rules: { userAgent: string; allow: string[]; disallow: string[] }[]
  sitemap: string
  host?: string
}

export function buildRobots(origin: string = siteOrigin()): RobotsRules {
  return {
    rules: [
      {
        userAgent: "*",
        allow: ["/"],
        disallow: ["/api/", ...privatePathPatterns(), "/_next/data/"],
      },
    ],
    sitemap: absoluteUrl("/sitemap.xml", origin),
  }
}
