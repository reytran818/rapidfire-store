"use client"

import { useRouter } from "next/navigation"
import { startTransition } from "react"
import { actionButtonClasses } from "@modules/design/components/action-button-classes"

/**
 * Honest page for a catalog page whose backend read failed through every attempt: says it could not be loaded, and
 * "Try again" renders the page again on the server (router.refresh) before clearing the boundary. A client boundary:
 * it covers navigations inside the app; a failed FIRST on-demand render is answered by pages/_error or pages/500.
 * A plain button with the ActionButton classes: this boundary ships with every catalog route, so it stays small.
 */
export default function CatalogReadError({ what, reset }: { what: string; reset: () => void }) {
  const router = useRouter()
  return (
    <div className="content-container grid justify-items-start gap-4 py-8 desktop:py-12" data-testid="catalog-read-error">
      <h1 className="font-display text-display font-bold">Not available right now.</h1>
      <p role="alert" className="text-body text-danger">
        {what} could not be loaded. Please try again in a moment.
      </p>
      <button
        type="button"
        className={actionButtonClasses({ variant: "outline" })}
        onClick={() =>
          startTransition(() => {
            router.refresh()
            reset()
          })
        }
      >
        Try again
      </button>
    </div>
  )
}
