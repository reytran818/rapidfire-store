// The addresses of the legal pages, apart from the pages' text so that the middleware does not carry that text.
export const LEGAL_SLUGS = ["terms", "privacy", "shipping-returns", "age-policy"] as const

/** An address below /legal that has no page. */
export function isUnknownLegalAddress(pathname: string) {
  const slug = /^\/[a-z]{2}\/legal\/([^/]+)\/?$/i.exec(pathname)?.[1]
  return slug !== undefined && !(LEGAL_SLUGS as readonly string[]).includes(slug)
}
