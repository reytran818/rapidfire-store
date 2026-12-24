"use client"

import { useRouter } from "next/navigation"
import { startTransition } from "react"
import { actionButtonClasses } from "@modules/design/components/action-button-classes"

/**
 * Last boundary inside the root layout: on a client navigation, a page whose LAYOUT read failed (the shared header,
 * menu and cart data come from the backend) lands here. A failed first server render is answered by pages/_error. Nothing is stored; Try again
 * renders the page again on the server. Self-contained on purpose (no shared client module with route boundaries).
 */
export default function CountryError({ reset }: { reset: () => void }) {
  const router = useRouter()
  return (
    <main className="content-container grid justify-items-start gap-4 py-12" data-testid="page-read-error">
      <h1 className="font-display text-display font-bold">Not available right now.</h1>
      <p role="alert" className="text-body text-danger">
        This page could not be loaded. Please try again in a moment.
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
    </main>
  )
}
