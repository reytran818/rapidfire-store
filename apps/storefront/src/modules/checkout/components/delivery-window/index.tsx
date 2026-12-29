"use client"

import CheckoutStepNumber from "../checkout-step-number"
import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { selectDeliveryWindow } from "@lib/bag/actions"
import { type DeliveryAvailability, getDeliveryWindows } from "@lib/data/delivery"
import type { FieldErrors } from "@lib/util/checkout-fields"
import { useCallback, useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import { Button, Heading, Text } from "@modules/common/components/ui"
import { FieldError } from "../one-screen/fields"
import {
  availabilityKey,
  pickableWindows,
  reconcileChoice,
} from "./logic"

type Props = {
  stepNumber: number
  cartId: string
  hasAddress: boolean
  availability: DeliveryAvailability
  /** What is wrong with the form that this part stands in. */
  errors?: FieldErrors
}
export default function DeliveryWindow({
  stepNumber,
  cartId,
  hasAddress,
  availability,
  errors = {},
}: Props) {
  const [data, setData] = useState(availability)
  const [chosen, setChosen] = useState(availability.selected?.start ?? "")
  const [error, setError] = useState<string | null>(null)
  const [renewalError, setRenewalError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const router = useRouter()
  const routerRef = useRef(router)
  routerRef.current = router
  const requests = useRequestGeneration([cartId, hasAddress])
  const saveRequests = useRequestGeneration([cartId, hasAddress])
  const busyRef = useRef(false)
  useEffect(() => {
    busyRef.current = false
    setBusy(false)
    setRenewalError(null)
  }, [cartId, hasAddress])
  useEffect(() => {
    const guard = requests
    return () => {
      guard.invalidate()
    }
  }, [requests])
  // Keep a ref to what is on screen so a read can tell it is recovering from
  // a failed initial read, and remember the content key of what is applied.
  const dataRef = useRef(availability)
  const appliedKey = useRef(availabilityKey(availability))
  // Counts snapshots applied from our own reads; a server snapshot that was
  // seen before the latest of them is older and must not replace it.
  const loadCount = useRef(0)
  const applyData = useCallback((next: DeliveryAvailability) => {
    // A reopened window resolves a capacity refusal, but says nothing about payment locks.
    const recorded = dataRef.current.selected
    if (
      !next.payment_recovery || !next.payment_renewal || !recorded ||
      next.selected?.start !== recorded.start || next.selected.end !== recorded.end
    ) {
      setRenewalError(null)
    } else if (!next.error && pickableWindows(next).some(
      (window) => window.start === recorded.start && window.end === recorded.end
    )) {
      setRenewalError((message) => message === "That delivery window is full. Choose another window." ? null : message)
    }
    dataRef.current = next
    appliedKey.current = availabilityKey(next)
    if (next.payment_recovery) setError(null)
    setData(next)
  }, [])
  // Fetch the windows; only the newest reply is applied, and never after unmount.
  // `clearError` is true for polls and manual refreshes (a good read supersedes
  // an old failure) and false after a save, unless payment recovery supersedes it.
  const load = useCallback(
    async ({ clearError }: { clearError: boolean }) => {
      const current = requests.begin()
      try {
        const fresh = await getDeliveryWindows(cartId)
        if (!current()) return
        if (fresh.error) {
          // A failed read says nothing about the cart: keep the last good state.
          setError(fresh.message ?? "Delivery windows could not be loaded.")
          return
        }
        const enabledChanged = fresh.enabled !== dataRef.current.enabled
        const refreshForm = enabledChanged || dataRef.current.error === true
        // The server owns which numbered steps are visible. Keep the current
        // step until the refreshed form can remove it and renumber its siblings.
        if (!enabledChanged) {
          loadCount.current += 1
          const before = dataRef.current.selected
          applyData(fresh)
          setChosen((current) => reconcileChoice(current, fresh, before))
        }
        if (clearError) setError(null)
        if (refreshForm) {
          routerRef.current.refresh()
          return true
        }
      } catch {
        if (!current()) return
        setError("Something went wrong. Please try again.")
      }
    },
    [cartId, applyData, requests]
  )
  // The server component rebuilds `availability` on every render. Apply a new
  // snapshot when its content differs from what is on screen and no save is
  // running; keep a pending pick while it is still offered. A snapshot seen
  // while busy is applied once the save ends, unless one of our own reads
  // landed after it arrived (that read is newer).
  const seenProp = useRef(availability)
  const seenAt = useRef(0)
  useEffect(() => {
    if (seenProp.current !== availability) {
      seenProp.current = availability
      seenAt.current = loadCount.current
    }
    if (busy) return
    if (loadCount.current !== seenAt.current) return
    if (appliedKey.current === availabilityKey(availability)) return
    requests.invalidate()
    const before = dataRef.current.selected
    applyData(availability)
    setChosen((current) => reconcileChoice(current, availability, before))
  }, [availability, busy, applyData, requests])
  useEffect(() => {
    if (!data.enabled || !hasAddress) return
    const timer = setInterval(() => {
      if (!busyRef.current) void load({ clearError: true }).catch(() => undefined)
    }, 60_000)
    return () => clearInterval(timer)
  }, [data.enabled, hasAddress, load])
  const run = async (action: (current: () => boolean) => Promise<void>) => {
    if (busyRef.current) return
    const current = saveRequests.begin()
    requests.invalidate()
    busyRef.current = true
    setBusy(true)
    try {
      await action(current)
    } catch {
      if (current()) setError("Something went wrong. Please try again.")
    } finally {
      if (current()) {
        busyRef.current = false
        setBusy(false)
      }
    }
  }
  if (!data.enabled) return null
  const title = (
    <Heading
      level="h2"
      id="delivery-window-heading"
      tabIndex={-1}
      className="rf-step-title rf-checkout-task-title"
    >
      <CheckoutStepNumber number={stepNumber} />
      Delivery window
    </Heading>
  )

  if (
    data.payment_recovery &&
    !data.payment_reselection &&
    !data.payment_renewal
  ) {
    return (
      <section
        aria-labelledby="delivery-window-heading"
        className="rf-checkout-step flex flex-col gap-4"
        data-open={false}
      >
        {title}
        <Text>
          Payment is processing. Check payment status before continuing.
        </Text>
        <p role="status">
          {data.selected
            ? `Recorded window: ${data.selected.label}`
            : "Delivery details need staff review."}
        </p>
        <LocalizedClientLink
          href="/help"
          className="underline min-h-[44px] inline-flex items-center"
        >
          Get delivery help
        </LocalizedClientLink>
      </section>
    )
  }
  const windows = pickableWindows(data)
  // The backend can list other windows that this payment does not allow the shopper to pick.
  const canChangeWindow = windows.some((window) => window.start !== (renewalError ? data.selected?.start : chosen))
  const errorText = [renewalError, error].filter(Boolean).join(" ")
  // Another window that was picked and not reserved is not the shopper's yet.
  const reserved = data.selected && (!chosen || chosen === data.selected.start) ? data.selected.start : ""
  const refresh = () =>
    run(async () => {
      setError(null)
      await load({ clearError: true })
    })
  const save = () =>
    run(async (current) => {
      setError(null)
      setRenewalError(null)
      const result = await selectDeliveryWindow(chosen)
      if (!current()) return
      if (!result.ok) {
        const message = result.message ?? "Choose a window again."
        if (data.payment_recovery && data.payment_renewal && chosen === data.selected?.start) {
          setRenewalError(message)
        } else {
          setError(message)
        }
        await load({ clearError: false })
        return
      }
      const refreshed = await load({ clearError: false })
      if (current() && !refreshed) routerRef.current.refresh()
    })
  const isOpen = hasAddress && (
    !data.selected || data.error === true ||
    data.payment_reselection === true || data.payment_renewal === true
  )

  return (
    <section
      aria-labelledby="delivery-window-heading"
      className="rf-checkout-step flex flex-col gap-4"
      data-open={isOpen}
    >
      {title}
      {/* The press looks at this field. Without it the backend alone decides: about a payment that is under way, and after a failed read. */}
      {!data.payment_recovery && !data.error && <input type="hidden" name="delivery_window" value={reserved} />}
      {!reserved && <FieldError name="delivery_window" errors={errors} />}
      {!hasAddress ? (
        <Text>Enter your delivery address to see available times.</Text>
      ) : (
        <>
          {data.payment_recovery ? (
            <Text>
              All times are Pacific.{" "}
              {data.payment_reselection
                ? "Reserve a window before you try to pay again."
                : "Renew your window if it’s still available."}{" "}
              Already paid? Check payment status before continuing.
            </Text>
          ) : (
            <Text>
              All times are Pacific. You can change your window before payment.
              Payment processing? Contact the store for changes.
            </Text>
          )}
          {!!windows.length && <Text>Next available: {windows[0].label}</Text>}
          {data.message && !(data.error && error) && (
            <p role={data.error ? "alert" : "status"} className={data.error ? "text-danger" : undefined}>{data.message}</p>
          )}
          {data.message && (
            <LocalizedClientLink
              href="/help"
              className="underline min-h-[44px] inline-flex items-center"
            >
              Get delivery help
            </LocalizedClientLink>
          )}
          {data.selected && (
            <p role="status">
              {data.payment_recovery ? "Recorded window: " : "Reserved: "}
              {data.selected.label}
              {!data.payment_recovery && data.selected.expires_at
                ? ". Held for 15 minutes; availability is checked again before payment."
                : "."}
            </p>
          )}
          {!!windows.length && (
            <>
              <label htmlFor="delivery-window" className="font-medium">
                {data.selected
                  ? "Your delivery window"
                  : "Next available delivery windows"}
              </label>
              <select
                id="delivery-window"
                className="w-full min-h-[44px] rounded-btn border border-hairline-strong bg-panel-sunken text-fg p-3"
                value={chosen}
                onChange={(e) => setChosen(e.target.value)}
              >
                <option value="">Pick a time</option>
                {windows.map((w) => (
                  <option key={w.start} value={w.start}>
                    {w.label}
                  </option>
                ))}
              </select>
              <Button
                type="button"
                disabled={
                  !windows.some((window) => window.start === chosen) || busy
                }
                onClick={() => void save()}
                aria-busy={busy}
              >
                Reserve this time
              </Button>
            </>
          )}
          {errorText && (
            <p role="alert" className="text-danger">
              {canChangeWindow ? errorText : errorText.replace("Choose another window.", "Select Refresh windows to check again.")}
            </p>
          )}
          <button
            type="button"
            disabled={busy}
            className="min-h-[44px] text-ui-fg-base underline self-start"
            aria-busy={busy}
            onClick={() => void refresh()}
          >
            Refresh windows
          </button>
        </>
      )}
    </section>
  )
}
