"use client"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { useRouteRefresh } from "@lib/revalidation/route-refresh"

import { removeBundleFromBag } from "@lib/bag/bundles"
import { useToast } from "@lib/context/toast-context"
import { clx } from "@modules/common/components/ui"
import { useEffect, useState } from "react"

/** A bundle is never changed line by line: this removes all of it. */
export default function RemoveBundleButton({
  instanceId,
  title,
  className,
}: {
  instanceId: string
  title: string
  className?: string
}) {
  const refreshRoute = useRouteRefresh()
  const toast = useToast()
  const [busy, setBusy] = useState(false)

  const requests = useRequestGeneration([instanceId])
  useEffect(() => { setBusy(false) }, [instanceId])
  const remove = async () => {
    const current = requests.begin()
    setBusy(true)
    try {
      const result = await removeBundleFromBag(instanceId)
      if (!current()) return
      if (!result.ok) {
        toast.show({ message: result.message ?? "Could not remove the bundle.", tone: "error" })
        return
      }
      toast.show({ message: `${title} removed`, tone: "info" })
      refreshRoute()
    } catch {
      if (!current()) return
      toast.show({ message: "We could not remove that bundle. Please try again.", tone: "error" })
    } finally {
      if (current()) setBusy(false)
    }
  }

  return (
    <button
      type="button"
      onClick={remove}
      disabled={busy}
      aria-label={`Remove bundle: ${title}`}
      className={clx(
        "inline-flex min-h-11 items-center rounded-btn px-2 text-chip font-bold uppercase text-fg-muted underline hover:text-fg disabled:opacity-50",
        className
      )}
      data-testid="bundle-remove"
    >
      {busy ? "Removing..." : "Remove bundle"}
    </button>
  )
}
