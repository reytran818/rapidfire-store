import Image from "next/image"
import type { ReactNode } from "react"
import { getBrandLogo } from "@lib/brand-logos"

/**
 * White marks require a dark tile supplied by the caller in both themes. The logo is decorative (empty alt, no broken
 * icon when a request fails); `showWordmark` keeps the brand name visible as text beside it.
 * next/image stays the renderer: these pages already reference it, so switching renderers would regroup shared chunks.
 */
export default function BrandMark({ slug, wordmark, className, showWordmark = false, eager = false }: {
  slug: string
  wordmark: ReactNode
  className?: string
  showWordmark?: boolean
  /** Only for logos in the first visible row, where a trace shows the logo is the page's LCP image. */
  eager?: boolean
}) {
  const logo = getBrandLogo(slug)
  if (!logo) return wordmark

  return (
    <>
      <Image className={`block object-contain ${className ?? "h-14 w-full max-w-40"}`}
        src={logo.src}
        width={logo.width}
        height={logo.height}
        alt=""
        loading={eager ? "eager" : "lazy"}
        sizes="160px"
      />
      {showWordmark && wordmark}
    </>
  )
}
