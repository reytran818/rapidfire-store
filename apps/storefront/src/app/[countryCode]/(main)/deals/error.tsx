"use client"

import ActionButton from "@modules/design/components/action-button"

export default function DealsError({ reset }: { reset: () => void }) {
  return (
    <div className="content-container grid justify-items-start gap-4 py-8 desktop:py-12">
      <h1 className="font-display text-display font-bold">Deals.</h1>
      <p role="alert" className="text-note text-danger">Deals could not be loaded. Please try again in a moment.</p>
      <ActionButton variant="outline" onClick={reset}>Try again</ActionButton>
    </div>
  )
}
