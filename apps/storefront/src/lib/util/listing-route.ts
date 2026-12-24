const OVERLAY_PARAMS = ["product", "bag", "menu", "search", "address", "filters"]

/**
 * Listing pages (all products, brand pages, a category narrowed by a filter)
 * show a back arrow beside the logo in the header.
 */
export const isListingRoute = (pathname: string, search: URLSearchParams) => {
  const path = pathname.replace(/^\/[a-z]{2}(?=\/|$)/, "") || "/"
  if (path === "/store") return true
  if (/^\/brands\/[^/]+/.test(path)) return true
  if (/^\/categories\/[^/]+/.test(path)) {
    const params = new URLSearchParams(search.toString())
    OVERLAY_PARAMS.forEach((p) => params.delete(p))
    return params.toString().length > 0
  }
  return false
}
