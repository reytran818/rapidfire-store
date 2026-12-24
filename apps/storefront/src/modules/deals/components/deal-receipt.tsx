import type { BundleQuote } from "@lib/data/deals"
import ActionButton from "@modules/design/components/action-button"
import type { ReactNode } from "react"
import { useReceiptDock } from "./use-receipt-dock"

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" })
const money = (cents: number) => dollars.format(cents / 100)

export type PricedQuote = Extract<BundleQuote, { ok: true; complete: true }>

export default function DealReceipt({
  id,
  picked,
  total,
  complete,
  priced,
  quoteError,
  addError,
  adding,
  added,
  addIcon,
  receiptIcon,
  boltIcon,
  add,
  retry,
}: {
  id: string
  picked: number
  total: number
  complete: boolean
  priced: PricedQuote | null
  quoteError: string | null
  addError: string | null
  adding: boolean
  added: boolean
  addIcon: ReactNode
  /** Server-rendered shared stickers, so the lazy builder chunk does not carry their module. */
  receiptIcon: ReactNode
  boltIcon: ReactNode
  add: () => void
  retry: () => void
}) {
  const dock = useReceiptDock()
  const remaining = total - picked
  const progress = total > 0 ? Math.min(100, (picked / total) * 100) : 0
  const error = quoteError ?? addError

  return (
    <section
      ref={dock}
      id={`${id}-receipt`}
      aria-labelledby={`${id}-receipt-heading`}
      className="rf-deal-decision rf-deal-v2-receipt"
      data-rf-accent="receipt"
      data-rf-arcade="1"
      data-added={added || undefined}
      tabIndex={-1}
    >
      <div className="rf-deal-v2-meter">
        <div className="rf-deal-v2-meter-labels">
          <h3 id={`${id}-receipt-heading`}>
            {(priced || added) && <span className="rf-deal-v2-receipt-icon">{receiptIcon}</span>}
            Your bundle
          </h3>
          <p data-testid="deal-progress">
            <span aria-hidden="true">{picked} / {total} picked</span>
            <span className="sr-only" aria-live="polite">{picked} of {total} picked</span>
          </p>
        </div>
        <div className="rf-deal-v2-progress" aria-hidden="true">
          <span className="rf-deal-v2-progress-fill" style={{ width: `${progress}%` }} />
          {(picked > 0 || added) && (
            <span className="rf-deal-v2-progress-marker" style={{ left: `clamp(0.5rem, ${progress}%, calc(100% - 0.5rem))` }}>
              <span className="rf-deal-v2-progress-bolt">{boltIcon}</span>
            </span>
          )}
        </div>
      </div>

      <div className="min-w-0" data-testid="deal-price">
        {priced ? (
          <>
            <p className="rf-deal-v2-ready text-chip font-bold uppercase text-fg-muted">Ready</p>
            <dl className="rf-deal-v2-quote">
              <div className="rf-deal-v2-comparison">
                <dt>Items separately</dt>
                <dd>{money(priced.list_cents)}</dd>
              </div>
              <div className="rf-deal-v2-total">
                <dt>Bundle price</dt>
                <dd data-testid="deal-total" data-value={priced.total_cents}>
                  {money(priced.total_cents)}
                </dd>
              </div>
              {Number.isSafeInteger(priced.savings_cents) && priced.savings_cents > 0 && (
                <div className="rf-deal-v2-savings">
                  <dt>You save</dt>
                  <dd data-testid="deal-savings">{money(priced.savings_cents)}</dd>
                </div>
              )}
            </dl>
          </>
        ) : !quoteError && (
          <p className="text-note text-fg-muted">
            {complete ? "Working out your bundle price..." : `Pick ${remaining} more to see your bundle price.`}
          </p>
        )}
      </div>
      <span className="sr-only" aria-live="polite">
        {priced ? `Bundle price ${money(priced.total_cents)}` : ""}
      </span>

      {error && (
        <div className="rf-deal-v2-receipt-error">
          <p role="alert" className="text-danger [overflow-wrap:anywhere]" data-testid="deal-error">{error}</p>
          {quoteError && (
            <button type="button" onClick={retry} className="min-h-11 font-bold underline" data-testid="deal-quote-retry">
              Try again
            </button>
          )}
        </div>
      )}

      <ActionButton
        size="md"
        fullWidth
        className="!whitespace-normal"
        disabled={!priced || adding}
        aria-busy={adding || undefined}
        onClick={add}
        trailing={!adding && addIcon}
        data-testid="deal-add"
      >
        {adding ? "Adding..." : "Add to cart"}
      </ActionButton>
      <a href={`#${id}-products`} className="rf-deal-v2-jump justify-self-start">Back to products</a>
    </section>
  )
}
