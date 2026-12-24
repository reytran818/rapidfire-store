type ShareNavigator = {
  share?: (data: { title: string; url: string }) => Promise<void>
  clipboard?: { writeText: (text: string) => Promise<void> }
}

type ProductLink = {
  origin: string
  countryCode: string
  handle: string
  variantId?: string
}

/** Keep overlay parameters and unrelated page queries out of a product share. */
export function productShareUrl({ origin, countryCode, handle, variantId }: ProductLink) {
  const url = new URL(
    `/${encodeURIComponent(countryCode)}/products/${encodeURIComponent(handle)}`,
    origin,
  )
  if (variantId) url.searchParams.set("v_id", variantId)
  return url.href
}

export async function shareProduct({
  title,
  navigator,
  ...link
}: ProductLink & {
  title: string
  navigator: ShareNavigator
}): Promise<"shared" | "copied" | "canceled" | "unavailable"> {
  const url = productShareUrl(link)
  try {
    if (navigator.share) {
      await navigator.share({ title, url })
      return "shared"
    }
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(url)
      return "copied"
    }
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") return "canceled"
  }
  return "unavailable"
}
