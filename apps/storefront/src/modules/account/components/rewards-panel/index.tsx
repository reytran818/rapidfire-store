import { Loyalty } from "@lib/data/loyalty"
import { convertToLocale } from "@lib/util/money"
import { formatOrderDate } from "@lib/util/order-date"

type RewardsPanelProps = {
  loyalty: Loyalty | null
}

const money = (cents: number) =>
  convertToLocale({ amount: cents / 100, currency_code: "usd" })

const percent = (value: number) => `${Number(value.toFixed(3))}%`

/**
 * Store credit from GET /store/customers/me/loyalty: available now, pending (inside the hold period) and the history.
 * With the programme on it also explains how the credit is earned. With it off, the customer's own balance, pending
 * credit, amount owed or history still show as plain facts (no earning offer, no tier); all zero renders nothing.
 */
const RewardsPanel = ({ loyalty }: RewardsPanelProps) => {
  if (!loyalty) return null
  const { program } = loyalty
  const on = Boolean(program?.enabled)
  const hasFacts = [loyalty.store_credit_cents, loyalty.available_cents, loyalty.pending_cents, loyalty.reserved_cents, loyalty.clawback_cents]
    .some((cents) => typeof cents === "number" && cents !== 0)
    || (loyalty.recent_entries?.length ?? 0) > 0 || (loyalty.pending_entries?.length ?? 0) > 0
  if (!on && !hasFacts) return null
  const entries = (loyalty.recent_entries ?? []).slice(0, 10)

  const reservedNote =
    loyalty.reserved_cents > 0
      ? `${money(loyalty.reserved_cents)} is set aside on a cart you have not placed yet.`
      : null

  return (
    <section
      className="original-rewards grid min-w-0 gap-4 rounded-panel border border-hairline bg-panel p-4 small:p-6"
      aria-labelledby="rewards-heading"
      data-testid="rewards-panel"
    >
      <div className="flex items-center gap-x-3">
        <h2 id="rewards-heading" className="text-section-title font-bold">
          Store credit
        </h2>
        {on && loyalty.tier && (
          <span
            className="uppercase text-small-semi text-ui-fg-subtle border border-hairline rounded-chip px-3 py-0.5"
            data-testid="rewards-tier"
          >
            {loyalty.tier}
          </span>
        )}
      </div>

      {on && <p className="text-base-regular text-ui-fg-subtle" data-testid="rewards-program-note">
        {`You earn cash back as store credit on every paid order${
              program.tiers.length
                ? ` (${program.tiers.map((t) => percent(t.rate_percent)).join(", ")} depending on the size of the order)`
                : ""
            }. Use it at checkout on orders of ${money(program.min_order_cents)} or more; shipping is always paid.${
              program.hold_days > 0
                ? ` New cash back is ready to use ${program.hold_days} day${program.hold_days === 1 ? "" : "s"} after your order is paid.`
                : ""
            }`}
      </p>}

      {on && <p className="text-base-regular text-fg [overflow-wrap:anywhere]">
        Balance · {loyalty.store_credit_cents.toLocaleString("en-US")} points ({money(loyalty.store_credit_cents)})
      </p>}
      <dl className="grid grid-cols-[minmax(0,1fr)] small:grid-cols-2 gap-4">
        <div className="flex min-w-0 flex-col gap-y-2">
          <dt className="uppercase text-base-regular text-ui-fg-subtle">
            Available
          </dt>
          <dd
            className="text-[1.0625rem] font-semibold small:text-3xl-semi leading-none [overflow-wrap:anywhere]"
            data-testid="rewards-credit"
            data-value={loyalty.available_cents}
          >
            {money(loyalty.available_cents)}
          </dd>
          {reservedNote && (
            <span className="text-small-regular text-ui-fg-subtle">
              {reservedNote}
            </span>
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-y-2">
          <dt className="uppercase text-base-regular text-ui-fg-subtle">
            Pending
          </dt>
          <dd
            className="text-[1.0625rem] font-semibold small:text-3xl-semi leading-none [overflow-wrap:anywhere]"
            data-testid="rewards-pending"
            data-value={loyalty.pending_cents}
          >
            {money(loyalty.pending_cents)}
          </dd>
          {loyalty.pending_cents > 0 && (
            <span className="text-small-regular text-ui-fg-subtle">
              Earned, ready to use after the wait shown below.
            </span>
          )}
        </div>
      </dl>

      {loyalty.clawback_cents > 0 && (
        <p
          className="rounded-panel border border-hairline bg-panel p-3 text-base-regular"
          role="status"
          data-testid="rewards-clawback"
        >
          A refund took back {money(loyalty.clawback_cents)} of {on ? "cash back" : "store credit"} you
          had already used.{on && " Store credit is paused until your next rewards cover it."}
        </p>
      )}

      {(loyalty.pending_entries?.length ?? 0) > 0 && (
        <ul className="flex flex-col gap-y-2" data-testid="rewards-pending-entries">
          {loyalty.pending_entries.map((entry) => (
            <li
              key={entry.id}
              className="flex items-center justify-between text-small-regular text-ui-fg-subtle"
            >
              <span>
                Order #{entry.order_display_id ?? ""}
                {formatOrderDate(entry.release_at) && (
                  <span className="ml-2">
                    ready {formatOrderDate(entry.release_at)}
                  </span>
                )}
              </span>
              <span className="text-ui-fg-base font-semibold">
                {money(entry.amount_cents)}
              </span>
            </li>
          ))}
        </ul>
      )}

      {entries.length > 0 && (
        <div className="flex min-w-0 flex-col gap-y-2">
          <h3 className="text-base-semi">History</h3>
          <ul className="flex flex-col gap-y-2" data-testid="rewards-entries">
            {entries.map((entry, index) => {
              const label =
                entry.label ??
                entry.description ??
                entry.reason ??
                entry.type ??
                "Activity"
              const cents =
                entry.delta_credit_cents ??
                (typeof entry.points === "number"
                  ? Math.round(entry.points * 100)
                  : null)
              const when = formatOrderDate(entry.created_at)

              return (
                <li
                  key={entry.id ?? index}
                  className="flex items-center justify-between gap-x-4 text-small-regular text-ui-fg-subtle"
                >
                  <span>
                    {label}
                    {entry.order_display_id && (
                      <span className="ml-2">#{entry.order_display_id}</span>
                    )}
                    {when && <span className="ml-2">{when}</span>}
                  </span>
                  {typeof cents === "number" && (
                    <span className="text-ui-fg-base font-semibold whitespace-nowrap">
                      {cents > 0 ? "+" : cents < 0 ? "-" : ""}
                      {money(Math.abs(cents))}
                    </span>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </section>
  )
}

export default RewardsPanel
