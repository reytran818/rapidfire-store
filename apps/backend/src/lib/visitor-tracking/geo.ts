// Geography without any paid lookup or network call.
//
// Cloudflare adds `CF-IPCountry` to every proxied request and, when "Add
// visitor location headers" is switched on (Rules > Managed Transforms),
// `cf-ipcity`, `cf-region` and `cf-region-code`. Those are read here. With
// nothing in front (local development) the fields are simply null; a shopper's
// address is never sent to a third party to find out where they are.
//
// The headers are as trustworthy as the path to the origin: nginx only accepts
// Cloudflare's addresses in production, so a client cannot set them. They only
// feed an analytics breakdown, and every value is length- and character-limited.

type Headers = Record<string, string | string[] | undefined>

export type Geo = { country: string | null; region: string | null; city: string | null }

function one(headers: Headers, name: string): string | null {
  const value = headers[name]
  const raw = Array.isArray(value) ? value[0] : value
  return typeof raw === "string" && raw.trim() ? raw.trim() : null
}

function clean(value: string | null, max: number): string | null {
  if (!value) {
    return null
  }
  let decoded = value
  try {
    decoded = decodeURIComponent(value)
  } catch {
    // keep the raw value
  }
  // Letters (any script), marks, digits, space, apostrophe, dot, hyphen, comma.
  const safe = decoded.replace(/[^\p{L}\p{M}\p{N} '.,-]/gu, "").replace(/\s+/g, " ").trim()
  return safe ? safe.slice(0, max) : null
}

export function geoFromHeaders(headers: Headers): Geo {
  const countryRaw = one(headers, "cf-ipcountry")?.toUpperCase() ?? null
  // XX = unknown, T1 = Tor.
  const country = countryRaw && /^[A-Z]{2}$/.test(countryRaw) && countryRaw !== "XX" && countryRaw !== "T1" ? countryRaw : null
  return {
    country,
    region: clean(one(headers, "cf-region") ?? one(headers, "cf-region-code"), 80),
    city: clean(one(headers, "cf-ipcity"), 80),
  }
}
