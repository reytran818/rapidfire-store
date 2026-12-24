import { PRIVATE_SEGMENTS } from "../seo/site"
import { canonicalHostname } from "./canonical-host"

export { canonicalHostname } from "./canonical-host"

export type RedirectMap = Record<string, string>

function finalPublicDestination(path: string): string {
  // Collections have no catalog screen; their page falls back to the store.
  return path.replace(/^\/([a-z]{2})\/collections\/[^/]+$/, "/$1/store")
}

function isCollectionPath(pathname: string): boolean {
  // Match the unconstrained [countryCode] route and keep encoded slashes in the handle.
  const segments = pathname.replace(/\/+$/, "").split("/")
  const route = segments.slice(1, -1).map((segment) => decodeURIComponent(segment))
  return Boolean(segments.at(-1)) &&
    (route.length === 1 || (route.length === 2 && Boolean(route[0]))) &&
    route.at(-1)?.toLowerCase() === "collections"
}

export function isPublicRedirectRequest(url: URL, method = "GET"): boolean {
  if (!["GET", "HEAD"].includes(method.toUpperCase())) return false
  let path = url.pathname
  try { path = decodeURIComponent(path) } catch { return false }
  // Compare decoded segments rather than prefixes; cover encoded and repeated separators too.
  const segments = path.toLowerCase().split(/[\\/]+/).filter(Boolean)
  const collection = isCollectionPath(url.pathname)
  if ((path.includes(".") && !collection) || ["api", "_next", "images", "assets", "png", "svg", "jpg", "jpeg", "gif", "webp"].includes(segments[0])) return false
  // Next routes [countryCode] without a two-letter constraint. Protect private sections
  // under any prefix, including unknown regions and legacy lobby URLs.
  const privateSections: readonly string[] = [...PRIVATE_SEGMENTS, "orders", "cashapp", "crypto"]
  // Encoded separators inside [countryCode] must not push the private route out of view.
  const routeSegments = url.pathname.split("/").filter(Boolean).slice(0, 2)
    .flatMap((segment) => decodeURIComponent(segment).toLowerCase().split(/[\\/]+/))
  return ![...segments.slice(0, 2), ...routeSegments].some((segment) => privateSections.includes(segment))
}

export function matchOldSiteRedirect(
  url: URL,
  redirects: RedirectMap,
  requestHost: string,
  canonicalHost?: string,
  options: { method?: string; countryCode?: string } = {}
): string | null {
  if (!isPublicRedirectRequest(url, options.method)) return null
  const canonical = canonicalHostname(canonicalHost)
  const hostChanged = canonical !== null && requestHost.toLowerCase().replace(/:443$/, "") !== canonical
  let path = url.pathname.replace(/\/+$/, "") || "/"
  try { path = decodeURIComponent(path).toLowerCase() } catch { /* Malformed old slugs use the store fallback. */ }
  const legacy = path === "/" || path === "/lobby" || path.startsWith("/lobby/")
  const collection = isCollectionPath(url.pathname)
  if (!legacy && !hostChanged && !collection) return null

  let target: string | undefined
  if (legacy) {
    const brand = path === "/lobby/brands" ? url.searchParams.get("id")?.toLowerCase() : undefined
    target = brand ? redirects[`${path}?id=${encodeURIComponent(brand)}`] ?? "/us/brands" : redirects[path]
    target ??= path === "/" || path === "/lobby" || path === "/lobby/membership" ? "/us" : "/us/store"
    if (!/^\/us(?:\/[a-z0-9_-]+)*$/.test(target)) throw new Error("Unsafe old-site redirect target")
    target = finalPublicDestination(target)
  }
  // Retired collections use the US store fallback before any backend region read.
  // Host-only redirects still wait for region selection to land in one hop.
  if (!legacy && !collection && !options.countryCode) return null
  if (options.countryCode && !/^[a-z]{2}$/.test(options.countryCode)) throw new Error("Unsafe redirect country code")
  if (!legacy && collection) target = `/${options.countryCode || "us"}/store`
  const destination = new URL(url)
  if (canonical) {
    destination.protocol = "https:"
    destination.host = canonical
    destination.port = ""
  }
  if (!legacy && !collection && url.pathname.split("/")[1]?.toLowerCase() !== options.countryCode) {
    destination.pathname = `/${options.countryCode}${url.pathname}`
  }
  if (target) {
    destination.pathname = target
    destination.search = ""
    destination.hash = ""
    url.searchParams.forEach((value, key) => {
      if (/^utm_[a-z0-9_]+$/.test(key) || (key === "tier" && target!.startsWith("/us/categories/") && /^[a-z0-9_-]+$/i.test(value))) destination.searchParams.append(key, value)
    })
  }
  return canonical ? destination.href : destination.pathname + destination.search
}
