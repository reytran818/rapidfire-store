// Right after an upload the shop is asked once for the photo in the sizes phones and laptops use. The server makes each
// size at the first request and Cloudflare keeps it, so no shopper is the one who waits. Only a head start: a request
// that fails is not repeated, the size is then made when somebody opens the page.

/** Widths and quality the product pictures of the storefront ask for (next.config.js, `quality={75}`). */
export const WARM_WIDTHS = [256, 400, 640, 828, 1080, 1440] as const
const QUALITY = 75
const TIMEOUT_MS = 20_000

export function warmUrls(photoUrl: string, storefrontUrl: string | undefined): string[] {
  if (!storefrontUrl) return []
  try {
    const shop = new URL(storefrontUrl)
    // A development shop is often not running, and there is nothing in front of it to fill.
    if (shop.protocol !== "https:" || new URL(photoUrl).protocol !== "https:") return []
    return WARM_WIDTHS.map((w) => `${shop.origin}/_next/image?url=${encodeURIComponent(photoUrl)}&w=${w}&q=${QUALITY}`)
  } catch {
    return []
  }
}

let queue: Promise<void> = Promise.resolve()

/** One picture at a time per server process, so a large upload never crowds out shoppers. Never rejects. */
export function warmPhotos(photoUrls: string[], storefrontUrl: string | undefined, get: typeof fetch = fetch): Promise<void> {
  const urls = photoUrls.flatMap((url) => warmUrls(url, storefrontUrl))
  queue = queue.then(async () => {
    for (const url of urls) {
      try {
        const res = await get(url, {
          headers: { accept: "image/avif,image/webp,*/*" },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        })
        await res.arrayBuffer()
      } catch {
        // see above: only a head start
      }
    }
  })
  return queue
}
