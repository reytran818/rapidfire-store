"use client"

import { createContext, useCallback, useContext, useMemo, useState } from "react"

// QA walk finding 2: after a quantity change the cart page kept showing the previous line total, subtotal and shipping
// line with only a small spinner, and the select jumped back to the old quantity while the save ran. Totals on this page
// are the server cart's; until the server cart for the latest change has arrived they are marked "Updating cart"
// (aria-busy, a visible label) instead of looking final. Outside a provider (checkout preview) nothing is marked.

type CartUpdating = { updating: boolean; begin: (id: string) => void; end: (id: string) => void }

const noop: CartUpdating = { updating: false, begin: () => {}, end: () => {} }
const Context = createContext<CartUpdating>(noop)

export const useCartUpdating = () => useContext(Context)

export function CartUpdatingProvider({ children }: { children: React.ReactNode }) {
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set())
  const begin = useCallback((id: string) => setIds((s) => (s.has(id) ? s : new Set(s).add(id))), [])
  const end = useCallback(
    (id: string) =>
      setIds((s) => {
        if (!s.has(id)) return s
        const next = new Set(s)
        next.delete(id)
        return next
      }),
    []
  )
  const value = useMemo(() => ({ updating: ids.size > 0, begin, end }), [ids, begin, end])
  return (
    <Context.Provider value={value}>
      {children}
      <p role="status" aria-live="polite" className="sr-only" data-testid="cart-updating-status">
        {value.updating ? "Updating cart" : ""}
      </p>
    </Context.Provider>
  )
}

/**
 * Totals that belong to the server cart: labelled "Updating cart..." and aria-busy while a change is still being saved.
 * No dimming: faded figures would drop below text contrast.
 */
export function CartUpdatingRegion({ children, className, label = true }: { children: React.ReactNode; className?: string; label?: boolean }) {
  const { updating } = useCartUpdating()
  return (
    <div
      aria-busy={updating || undefined}
      data-testid="cart-updating-region"
      // A label-less region whose content renders nothing (no shipping nudge) is hidden, so it adds no flex gap.
      className={label ? className : [className, "empty:hidden"].filter(Boolean).join(" ")}
    >
      {label && (
        // Always in the flow, only hidden while nothing is saving: its line never comes and goes, so the summary
        // below it never moves when a save finishes (review qa10-fixes finding 4, CLS).
        <p
          className={updating ? "text-note text-fg-muted" : "invisible text-note text-fg-muted"}
          aria-hidden="true"
          data-testid="cart-updating-label"
        >
          Updating cart...
        </p>
      )}
      {children}
    </div>
  )
}
