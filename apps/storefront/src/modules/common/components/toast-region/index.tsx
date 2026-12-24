"use client"

import { Toast, useToastState } from "@lib/context/toast-context"
import { clsx as clx } from "clsx"
import { useEffect, useRef } from "react"

/**
 * Toasts slide up from the bottom, above the mobile tab bar (and the checkout
 * bar when it is showing): `bottom` follows --rf-bottom-offset plus
 * --rf-bottom-lift. Polite live region for info and success, assertive for
 * errors. Pauses while hovered or focused. Motion: transform and opacity only,
 * collapsed to an instant change under prefers-reduced-motion (globals.css).
 */
export default function ToastRegion() {
  const { toasts, dismiss, remove } = useToastState()
  return (
    <div
      className="pointer-events-none fixed inset-x-0 z-toast flex flex-col items-center gap-2 px-4"
      style={{
        bottom:
          "calc(var(--rf-bottom-offset) + var(--rf-bottom-lift, 0px) + 12px)",
      }}
    >
      {toasts.map((toast) => (
        <ToastItem
          key={toast.id}
          toast={toast}
          onDismiss={() => dismiss(toast.id)}
          onGone={() => remove(toast.id)}
        />
      ))}
    </div>
  )
}

function ToastItem({
  toast,
  onDismiss,
  onGone,
}: {
  toast: Toast
  onDismiss: () => void
  onGone: () => void
}) {
  const timer = useRef<number | undefined>(undefined)
  const paused = useRef(false)

  const arm = () => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      if (!paused.current) onDismiss()
    }, toast.duration)
  }

  useEffect(() => {
    arm()
    return () => window.clearTimeout(timer.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toast.id])

  return (
    <div
      role={toast.tone === "error" ? "alert" : "status"}
      data-testid="toast"
      data-tone={toast.tone}
      onMouseEnter={() => {
        paused.current = true
      }}
      onMouseLeave={() => {
        paused.current = false
        arm()
      }}
      onFocus={() => {
        paused.current = true
      }}
      onBlur={() => {
        paused.current = false
        arm()
      }}
      onAnimationEnd={(event) => {
        if (toast.leaving && event.target === event.currentTarget) onGone()
      }}
      className={clx(
        "pointer-events-auto flex w-full max-w-[420px] items-center gap-3 rounded-btn border px-4 py-2 shadow-modal",
        toast.leaving ? "rf-toast-out" : "rf-toast-in",
        toast.tone === "error"
          ? "border-hairline-strong bg-panel-raised text-danger"
          : "border-hairline-strong bg-panel-raised text-fg"
      )}
    >
      <p className="min-w-0 flex-1 py-1 text-body font-medium">{toast.message}</p>
      {toast.action && (
        <button
          type="button"
          onClick={() => {
            toast.action?.onClick()
            onDismiss()
          }}
          data-testid="toast-action"
          className={clx(
            "-my-1 flex min-h-11 shrink-0 items-center rounded-btn px-3 font-display font-bold underline underline-offset-4",
            toast.tone === "error" ? "text-fg" : "text-canvas"
          )}
        >
          {toast.action.label}
        </button>
      )}
    </div>
  )
}
