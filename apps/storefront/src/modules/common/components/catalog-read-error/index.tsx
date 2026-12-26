"use client"

import type { ReactNode } from "react"
import { cutOff } from "@lib/util/cut-off"
import { actionButtonClasses } from "@modules/design/components/action-button-classes"

/**
 * What every error page of the shop shows (app/global-error.tsx and the routes' error.tsx): a part of a page that has
 * already started could not be loaded. A failed FIRST on-demand render is answered by pages/_error or pages/500.
 * "Try again" loads the page anew. Asked for inside the app, a server that does not answer would leave the shopper
 * without a sign for 8 seconds (scripts/next-lost-request-patch.cjs).
 * It ships with every page, so it stays small: plain links with the ActionButton classes.
 * Empty for 3 seconds when the answer was cut off: the visitor is probably leaving (lib/util/cut-off.ts).
 */
export default function CatalogReadError({ what, error, children }: { what: string; error: Error; children?: ReactNode }) {
  return (
    <div
      className={`content-container grid justify-items-start gap-4 py-8 desktop:py-12 ${cutOff(error) ? "rf-cut-off" : ""}`}
      data-testid="catalog-read-error"
    >
      <h1 className="font-display text-display font-bold">Not available right now.</h1>
      <p role="alert" className="text-body text-danger">
        {what} could not be loaded. Please try again in a moment.
      </p>
      <a href="" className={actionButtonClasses({ variant: "outline" })}>
        Try again
      </a>
      {children}
    </div>
  )
}
