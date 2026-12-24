import { Loyalty } from "@lib/data/loyalty"
import { convertToLocale } from "@lib/util/money"

type RewardsPanelProps = {
  loyalty: Loyalty | null
}

const money = (cents: number) =>
  convertToLocale({ amount: cents / 100, currency_code: "usd" })

const formatDate = (value?: string | null) => {
  if (!value) {
    return null
  }

  const date = new Date(value)

  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleDateString("en-US", {
        year: "numeric",
        month: "short",
        day: "numeric",
      })
}

const percent = (value: number) => `${Number(value.toFixed(3))}%`

/**
 * Store credit from GET /store/customers/me/loyalty: available now, pending (inside the hold period) and the history.
 * Balances show whether or not the programme is on; earning and spending only happen while it is. Renders nothing
 * when the endpoint is not there (loyalty is null).
 */
const RewardsPanel = ({ loyalty }: RewardsPanelProps) => {
  if (!loyalty) {
    return null
  }

  const { program } = loyalty
  const entries = loyalty.recent_entries.slice(0, 10)
  const hasAnything =
    loyalty.store_credit_cents > 0 ||
    loyalty.pending_cents > 0 ||
    loyalty.clawback_cents > 0 ||
    entries.length > 0

  // With the programme off and nothing to show, the panel would only be noise.
  if (!program.enabled && !hasAnything) {
    return null
  }

  const reservedNote =
    loyalty.reserved_cents > 0
      ? `${money(loyalty.reserved_cents)} is set aside on a cart you have not placed yet.`
      : null

  return (
    <section
      className="original-rewards flex flex-col gap-y-4 py-8 border-t border-hairline"
      aria-labelledby="rewards-heading"
      data-testid="rewards-panel"
    >
      <div className="flex items-center gap-x-3">
        <h3 id="rewards-heading" className="text-large-semi">
          Rewards
        </h3>
        {loyalty.tier && (
          <span
            className="uppercase text-small-semi text-ui-fg-subtle border border-hairline rounded-chip px-3 py-0.5"
            data-testid="rewards-tier"
          >
            {loyalty.tier}
          </span>
        )}
      </div>

      <p className="text-base-regular text-ui-fg-subtle" data-testid="rewards-program-note">
        {program.enabled
          ? `You earn cash back as store credit on every paid order${
              program.tiers.length
                ? ` (${program.tiers.map((t) => percent(t.rate_percent)).join(", ")} depending on the size of the order)`
                : ""
            }. Use it at checkout on orders of ${money(program.min_order_cents)} or more; shipping is always paid.${
              program.hold_days > 0
                ? ` New cash back is ready to use ${program.hold_days} day${program.hold_days === 1 ? "" : "s"} after your order is paid.`
                : ""
            }`
          : "Rewards are not earning or being spent right now. Your balance is safe and shows here."}
      </p>

      <dl className="grid grid-cols-2 gap-4 small:max-w-xl">
        <div className="flex flex-col gap-y-2">
          <dt className="uppercase text-base-regular text-ui-fg-subtle">
            Available
          </dt>
          <dd
            className="text-3xl-semi leading-none"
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
        <div className="flex flex-col gap-y-2">
          <dt className="uppercase text-base-regular text-ui-fg-subtle">
            Pending
          </dt>
          <dd
            className="text-3xl-semi leading-none"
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
          A refund took back {money(loyalty.clawback_cents)} of cash back you
          had already used. Store credit is paused until your next rewards
          cover it.
        </p>
      )}

      {loyalty.pending_entries.length > 0 && (
        <ul className="flex flex-col gap-y-2" data-testid="rewards-pending-entries">
          {loyalty.pending_entries.map((entry) => (
            <li
              key={entry.id}
              className="flex items-center justify-between text-small-regular text-ui-fg-subtle"
            >
              <span>
                Order #{entry.order_display_id ?? ""}
                {formatDate(entry.release_at) && (
                  <span className="ml-2">
                    ready {formatDate(entry.release_at)}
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
        <div className="flex flex-col gap-y-2">
          <h4 className="text-base-semi">History</h4>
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
              const when = formatDate(entry.created_at)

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
