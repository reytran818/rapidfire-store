"use client"

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react"

export type ToastAction = { label: string; onClick: () => void }
export type Toast = {
  id: number
  message: string
  tone: "info" | "success" | "error"
  action?: ToastAction
  /** Milliseconds on screen; errors and actions stay longer. */
  duration: number
  leaving: boolean
}

type ToastInput = {
  message: string
  tone?: Toast["tone"]
  action?: ToastAction
  duration?: number
}

type ToastContextValue = {
  toasts: Toast[]
  show: (input: ToastInput) => number
  dismiss: (id: number) => void
  /** Called by the region once a leaving toast has finished animating. */
  remove: (id: number) => void
}

const ToastContext = createContext<ToastContextValue | null>(null)

const MAX_VISIBLE = 3

const NOOP = { show: () => 0, dismiss: () => {} }

export const useToast = () => {
  const ctx = useContext(ToastContext)
  const show = ctx?.show
  const dismiss = ctx?.dismiss
  // Outside the provider (checkout layout, error pages): a no-op keeps callers simple.
  return useMemo(() => (show && dismiss ? { show, dismiss } : NOOP), [show, dismiss])
}

export const useToastState = () => {
  const ctx = useContext(ToastContext)
  if (!ctx) throw new Error("useToastState must be used within a ToastProvider")
  return ctx
}

/** Toasts for confirmations, undo and rolled-back changes (rendered by ToastRegion above the tab bar). */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const nextId = useRef(1)

  const dismiss = useCallback((id: number) => {
    setToasts((list) => list.map((t) => (t.id === id ? { ...t, leaving: true } : t)))
  }, [])

  const remove = useCallback((id: number) => {
    setToasts((list) => list.filter((t) => t.id !== id))
  }, [])

  const show = useCallback((input: ToastInput) => {
    const id = nextId.current++
    const tone = input.tone ?? "info"
    const toast: Toast = {
      id,
      message: input.message,
      tone,
      action: input.action,
      duration: input.duration ?? (tone === "error" || input.action ? 6000 : 3000),
      leaving: false,
    }
    setToasts((list) => {
      const live = list.filter((t) => !t.leaving)
      const kept = live.slice(Math.max(0, live.length - (MAX_VISIBLE - 1)))
      return [...kept, toast]
    })
    return id
  }, [])

  const value = useMemo(
    () => ({ toasts, show, dismiss, remove }),
    [toasts, show, dismiss, remove]
  )
  return <ToastContext.Provider value={value}>{children}</ToastContext.Provider>
}
