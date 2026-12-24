"use client"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { submitConfirmSubscription } from "@lib/data/email-preferences"
import { Button } from "@modules/common/components/ui"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import Sticker from "@modules/common/icons/sticker"
import { useEffect, useState } from "react"

/** Step 2 of the marketing double opt-in: one button, so a link scanner opening the link cannot confirm for the person. */
export default function ConfirmPanel({ token }: { token: string }) {
  const [state, setState] = useState<"idle" | "done" | "error" | "stale">("idle")

  const [pending, setPending] = useState(false)

  const requests = useRequestGeneration([token])
  useEffect(() => { setPending(false) }, [token])
  const run = async () => {
    const current = requests.begin()
    setPending(true)
    try {
      const out = await submitConfirmSubscription(token)
      if (!current()) return
      setState(out.ok ? "done" : out.reason === "superseded" || out.reason === "expired" ? "stale" : "error")
    } catch {
      if (!current()) return
      setState("error")
    } finally {
      if (current()) setPending(false)
    }
  }

  return (
    <div className="original-email-panel rf-ux-email-status" data-rf-accent="section" data-testid="confirm-page">
      <h1 className="text-balance font-display text-section-title font-bold">Confirm email preferences</h1>
      {state === "done" ? (
        <p className="flex items-start gap-2 text-prose text-fg" role="status" data-testid="confirm-done">
          <Sticker shape="check" size={18} />
          <span>
            Done. You will now receive Rapid Fire news and offers at this address. You can change this any time in your
            account, or with the unsubscribe link in any of those emails.
          </span>
        </p>
      ) : state === "stale" ? (
        <p className="text-base-regular text-danger" role="alert">
          This confirmation is out of date. Open Account, then Email preferences, to ask for a new one.
        </p>
      ) : (
        <>
          <p className="text-prose text-fg">
            Confirm that you want to receive Rapid Fire news and offers by email. Order and account emails are not affected.
          </p>
          <Button variant="primary" onClick={run} isLoading={pending} data-testid="confirm-button">
            Confirm
          </Button>
          {state === "error" && (
            <p role="alert" className="text-small-regular text-danger">
              We could not confirm your preferences. Please try again.
            </p>
          )}
        </>
      )}
      <LocalizedClientLink href="/" className="self-start text-note text-fg underline underline-offset-4">
        Back to Rapid Fire
      </LocalizedClientLink>
    </div>
  )
}
