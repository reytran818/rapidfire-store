"use client"

import { useLayoutEffect } from "react"
import { cutOff } from "@lib/util/cut-off"
import { restoreSavedTheme } from "@lib/util/theme"
import CatalogReadError from "@modules/common/components/catalog-read-error"
import { actionButtonClasses } from "@modules/design/components/action-button-classes"

/**
 * The last error page, in place of Next's "Application error: a client-side exception has occurred". It answers for a
 * page that has already started: an error in the title data, in a layout (the shared header, menu and cart data come
 * from the backend) or on a page without an error page of its own. A failed first answer of the server is pages/_error.
 * It takes the whole document, so it sets the saved theme itself and brings its own way back to the shop.
 * React only tells the console about an error that has an error page, so it is reported here, for the error beacon
 * (modules/monitoring). An answer that was cut off is no mistake of the shop.
 */
export default function LastErrorPage({ error }: { error: Error }) {
  useLayoutEffect(() => {
    restoreSavedTheme()
    if (!cutOff(error)) globalThis.reportError?.(error)
  }, [error])
  return (
    <html lang="en" data-age-gate="exempt">
      <body>
        <title>Not available right now | Rapid Fire</title>
        <main>
          <CatalogReadError what="This page" error={error}>
            {/* A plain link on purpose: the router is gone with the page. */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a href="/us/store" className={actionButtonClasses({ variant: "outline" })}>
              Shop all
            </a>
          </CatalogReadError>
        </main>
      </body>
    </html>
  )
}
