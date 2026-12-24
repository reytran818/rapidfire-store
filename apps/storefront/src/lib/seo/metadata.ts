import type { Metadata } from "next"
import { SITE_NAME, absoluteUrl, siteOrigin } from "./site"

// One place that builds a page's title, description, canonical, Open Graph and Twitter tags, so every public
// page says the same thing in the same shape. Explicit defaults preserve the shipped file images
// when a page supplies its own Open Graph or Twitter metadata object.

export type PageMeta = {
  /** Title segment; the root layout template appends "| Rapid Fire". */
  title?: string
  /** A complete title (the home page); skips the template. */
  absoluteTitle?: string
  description: string
  /** Site path with the country segment, e.g. "/us/products/blue-dream". */
  path: string
  /** Absolute image URL (a product photo). */
  image?: string | null
  noindex?: boolean
  type?: "website" | "article"
  origin?: string
}

const clip = (text: string, max: number) => {
  const t = text.replace(/\s+/g, " ").trim()
  if (t.length <= max) return t
  const cut = t.slice(0, max - 1)
  const space = cut.lastIndexOf(" ")
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[.,;:\s]+$/, "")}.`
}

export const metaDescription = (text: string) => clip(text, 160)

export const pageTitle = (title: string) => `${title} | ${SITE_NAME}`

export function pageMetadata(meta: PageMeta): Metadata {
  const origin = meta.origin ?? siteOrigin()
  const url = absoluteUrl(meta.path, origin)
  const description = metaDescription(meta.description)
  const shownTitle = meta.absoluteTitle ?? (meta.title ? pageTitle(meta.title) : SITE_NAME)
  return {
    ...(meta.absoluteTitle ? { title: { absolute: meta.absoluteTitle } } : meta.title ? { title: meta.title } : {}),
    description,
    alternates: { canonical: url },
    openGraph: {
      type: meta.type ?? "website",
      siteName: SITE_NAME,
      locale: "en_US",
      url,
      title: shownTitle,
      description,
      images: [{ url: meta.image || absoluteUrl("/opengraph-image.jpg", origin) }],
    },
    twitter: {
      card: "summary_large_image",
      title: shownTitle,
      description,
      images: [meta.image || absoluteUrl("/twitter-image.jpg", origin)],
    },
    ...(meta.noindex ? { robots: { index: false, follow: false } } : {}),
  }
}

