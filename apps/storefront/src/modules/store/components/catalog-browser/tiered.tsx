"use client"

import CatalogBrowser, { type CatalogBrowserProps } from "./index"
import TierSections from "./tier-sections"

/** The catalog browser with tier rails: only tiered category pages import this, so other listings skip the carousel. */
export default function TieredCatalogBrowser(props: Omit<CatalogBrowserProps, "tierRails">) {
  return <CatalogBrowser {...props} tierRails={TierSections} />
}
