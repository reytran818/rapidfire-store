"use client"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { submitUnsubscribe } from "@lib/data/email-preferences"
import { Button } from "@modules/common/components/ui"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import Sticker from "@modules/common/icons/sticker"
import { useEffect, useState } from "react"

type Props = { token: string; email: string; alreadyUnsubscribed: boolean }

/**
 * The unsubscribe page body: one button, no login. Opening the page changes nothing (link scanners open links);
 * pressing the button puts the address on the suppression list.
 */
export default function UnsubscribePanel({ token, email, alreadyUnsubscribed }: Props) {
  const [state, setState] = useState<"idle" | "done" | "error">(alreadyUnsubscribed ? "done" : "idle")

  const [pending, setPending] = useState(false)

  const requests = useRequestGeneration([token])
  useEffect(() => { setPending(false) }, [token])
  const run = async () => {
    const current = requests.begin()
    setPending(true)
    try {
      const out = await submitUnsubscribe(token)
      if (!current()) return
      setState(out.ok ? "done" : "error")
    } catch {
      if (!current()) return
      setState("error")
    } finally {
      if (current()) setPending(false)
    }
  }

  return (
    <div className="original-email-panel rf-ux-email-status" data-rf-accent="section" data-testid="unsubscribe-page">
      <h1 className="text-balance font-display text-section-title font-bold">Email preferences</h1>
      {state === "done" ? (
        <>
          <p className="flex items-start gap-2 text-prose text-fg" role="status" data-testid="unsubscribe-done">
            <Sticker shape="check" size={18} />
            <span>
              {email} is unsubscribed. We will not send reminders, offers or other marketing email to this address.
            </span>
          </p>
          <p className="text-small-regular text-ui-fg-subtle">
            Order and account emails still arrive, because they are about your orders and sign-in.
          </p>
        </>
      ) : (
        <>
          <p className="text-prose text-fg">
            Stop all reminder, offer and marketing email to <strong>{email}</strong>?
          </p>
          <Button variant="primary" onClick={run} isLoading={pending} data-testid="unsubscribe-button">
            Unsubscribe
          </Button>
          {state === "error" && (
            <p role="alert" className="text-small-regular text-danger">
              We could not unsubscribe you just now. Please try again.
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
