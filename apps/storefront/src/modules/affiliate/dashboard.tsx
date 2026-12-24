"use client"

import type { AffiliateDashboard } from "@lib/data/affiliate"
import LocalizedClientLink from "@modules/common/components/localized-client-link"
import { useState } from "react"

const money = (amount: number, currency: string) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() }).format(amount)

const date = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }) : ""

const STATUS: Record<string, string> = {
  pending: "Pending",
  approved: "Ready to pay",
  paid: "Paid",
  reversed: "Reversed",
  not_eligible: "Not eligible",
}

const CopyButton = ({ value, label }: { value: string; label: string }) => {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      className="min-h-11 min-w-11 justify-self-start rounded-btn border border-hairline-strong px-4 py-2 text-small-semi hover:bg-panel-raised"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value)
          setCopied(true)
          setTimeout(() => setCopied(false), 2000)
        } catch {}
      }}
      aria-label={`Copy ${label}`}
    >
      {copied ? "Copied" : "Copy"}
    </button>
  )
}

const Stat = ({ label, value, hint }: { label: string; value: string; hint?: string }) => (
  <div className="original-affiliate-stat flex min-w-0 flex-col gap-2 rounded-panel [overflow-wrap:anywhere] border border-hairline bg-panel px-2 py-4 small:px-4">
    <span className="text-small-regular uppercase text-ui-fg-subtle">{label}</span>
    <span className="text-large-semi tabular-nums" data-testid={`affiliate-stat-${label.toLowerCase().replace(/\s+/g, "-")}`}>
      {value}
    </span>
    {hint ? <span className="text-small-regular text-ui-fg-muted">{hint}</span> : null}
  </div>
)

export default function AffiliateDashboardView({ data }: { data: AffiliateDashboard }) {
  const { affiliate, codes, totals, referrals, payouts } = data
  const cur = totals.currency_code
  return (
    <div className="original-affiliate flex flex-col gap-y-8" data-testid="affiliate-dashboard">
      <div>
        <h1 className="font-display text-section-title font-bold">Affiliate dashboard</h1>
        {affiliate.status !== "active" ? (
          <p className="mt-3 rounded-panel border border-hairline bg-panel p-3 text-base-regular" role="status">
            Your affiliate account is {affiliate.status === "pending" ? "waiting for approval" : affiliate.status}. New
            orders do not earn commission right now.
          </p>
        ) : null}
        <p className="mt-4 max-w-prose text-prose text-fg-muted">
          You earn {affiliate.rate_percent}% of the item total (after discounts, before shipping and tax) on orders from
          your link. Commissions become payable once the order is paid and {affiliate.hold_days} days have passed
          without a refund. Clicks last {affiliate.window_days} days.
        </p>
      </div>

      <section aria-labelledby="aff-links" className="flex flex-col gap-y-3">
        <h2 id="aff-links" className="text-large-semi">
          Your link and code
        </h2>
        {codes.map((c) => (
          <div key={c.code} className="flex flex-col gap-3 rounded-panel border border-hairline bg-panel p-4" data-testid="affiliate-code">
            <div className="grid min-w-0 items-center gap-2 small:grid-cols-[minmax(0,1fr)_auto]">
              <span className="select-all font-mono text-base-semi [overflow-wrap:anywhere]">{c.code}</span>
              <CopyButton value={c.code} label="code" />
              {!c.active ? <span className="text-small-regular text-ui-fg-muted">Turned off</span> : null}
            </div>
            <div className="grid min-w-0 items-center gap-2 small:grid-cols-[minmax(0,1fr)_auto]">
              <span className="select-all text-note text-fg-muted [overflow-wrap:anywhere]">{c.link}</span>
              <CopyButton value={c.link} label="link" />
            </div>
            <span className="text-small-regular text-ui-fg-muted">{c.clicks} visits</span>
          </div>
        ))}
      </section>

      <section aria-labelledby="aff-bal" className="flex flex-col gap-y-3">
        <h2 id="aff-bal" className="text-large-semi">
          Balance
        </h2>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-3">
          <Stat label="Visits" value={String(data.clicks)} />
          <Stat label="Pending" value={money(totals.pending, cur)} hint="Not yet payable" />
          <Stat label="Ready to pay" value={money(totals.approved, cur)} />
          <Stat label="Paid" value={money(totals.paid, cur)} />
        </div>
        {totals.clawback > 0 ? (
          <p className="text-small-regular text-ui-fg-subtle">
            {money(totals.clawback, cur)} will be taken off your next payout (refunded orders that were already paid).
          </p>
        ) : null}
      </section>

      <section className="flex flex-col gap-y-3">
        <h2 id="aff-orders" className="text-large-semi">
          Orders referred
        </h2>
        {referrals.length === 0 ? (
          <p className="text-base-regular text-ui-fg-subtle">No orders yet. Share your link to get started.</p>
        ) : (
          <div
            role="region"
            aria-labelledby="aff-orders"
            tabIndex={0}
            className="min-w-0 overflow-x-auto focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-action-text"
          >
            <table className="w-full break-normal text-left text-note">
              <thead>
                <tr className="border-b border-hairline text-small-regular uppercase text-ui-fg-subtle">
                  <th scope="col" className="py-2 pr-4 font-normal">Order</th>
                  <th scope="col" className="py-2 pr-4 font-normal">Date</th>
                  <th scope="col" className="py-2 pr-4 text-right font-normal">Commission</th>
                  <th scope="col" className="py-2 font-normal">Status</th>
                </tr>
              </thead>
              <tbody>
                {referrals.map((r) => (
                  <tr key={r.id} className="border-b border-hairline" data-testid="affiliate-referral">
                    <td className="whitespace-nowrap py-2 pr-4 font-mono">{r.order_number}</td>
                    <td className="whitespace-nowrap py-2 pr-4">{date(r.ordered_at)}</td>
                    <td className="whitespace-nowrap py-2 pr-4 text-right tabular-nums">{money(r.commission_amount, r.currency_code)}</td>
                    <td className="py-2">
                      {STATUS[r.status] ?? r.status}
                      {r.status === "pending" && r.eligible_at ? (
                        <span className="block text-small-regular text-ui-fg-muted">Payable from {date(r.eligible_at)}</span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="aff-pay" className="flex flex-col gap-y-3">
        <h2 id="aff-pay" className="text-large-semi">
          Payouts
        </h2>
        {payouts.length === 0 ? (
          <p className="text-base-regular text-ui-fg-subtle">No payouts yet.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {payouts.map((p) => (
              <li key={p.id} className="flex flex-wrap justify-between gap-2 border-b border-hairline py-2 text-base-regular">
                <span>{date(p.paid_on)}</span>
                <span>{p.method}</span>
                <span className="font-semibold">{money(p.amount, p.currency_code)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <p className="text-small-regular text-ui-fg-muted">
        You are an independent affiliate. Follow the{" "}
        <LocalizedClientLink href="/affiliates/terms" className="underline underline-offset-4">
          affiliate terms
        </LocalizedClientLink>
        : disclose that you earn commission, direct nothing at people under 21 and make no health claims.
      </p>
    </div>
  )
}
