"use client"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { submitStockAlertConfirm } from "@lib/data/stock-alerts"
import { Button } from "@modules/common/components/ui"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import Sticker from "@modules/common/icons/sticker"
import { useEffect, useState } from "react"

/** Step 2 of a back-in-stock request: one button, so a link scanner opening the link cannot confirm for the person. */
export default function StockAlertConfirmPanel({ token }: { token: string }) {
  const [state, setState] = useState<"idle" | "done" | "stale" | "error">("idle")

  const [pending, setPending] = useState(false)

  const requests = useRequestGeneration([token])
  useEffect(() => { setPending(false) }, [token])
  const run = async () => {
    const current = requests.begin()
    setPending(true)
    try {
      const out = await submitStockAlertConfirm(token)
      if (!current()) return
      if (out.ok) {
        setState("done")
        return
      }
      setState(out.reason === "superseded" || out.reason === "expired" ? "stale" : "error")
    } catch {
      if (!current()) return
      setState("error")
    } finally {
      if (current()) setPending(false)
    }
  }

  return (
    <div className="original-email-panel rf-ux-email-status" data-rf-accent="section" data-testid="stock-alert-confirm-page">
      <h1 className="text-balance font-display text-section-title font-bold">Confirm your request</h1>
      {state === "done" ? (
        <p className="flex items-start gap-2 text-prose text-fg" role="status" data-testid="stock-alert-confirm-done">
          <Sticker shape="check" size={18} />
          <span>
            Done. We will email you once when this size is back in stock. The request lasts 90 days.
          </span>
        </p>
      ) : state === "stale" ? (
        <p className="text-base-regular text-danger" role="alert">
          This link is out of date. Open the product page and ask again for the newest confirmation email.
        </p>
      ) : (
        <>
          <p className="text-prose text-fg">
            Confirm that you want one email when this size is back in stock. Nothing is saved until you confirm.
          </p>
          <Button variant="primary" onClick={run} isLoading={pending} data-testid="stock-alert-confirm-button">
            Confirm
          </Button>
          {state === "error" && (
            <p role="alert" className="text-small-regular text-danger">
              We could not confirm your request. Please try again.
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
