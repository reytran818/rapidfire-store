import { offsetAfterEmptyPage } from "../../../lib/admin/paging"
import { defineRouteConfig } from "@medusajs/admin-sdk"
import { ShoppingCart } from "@medusajs/icons"
import { Alert, Badge, Button, Container, Heading, Input, Label, Switch, Table, Text, toast } from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { Link } from "react-router-dom"
import { getAbandoned, getSettings, type LifecycleSettings, money, saveSettings, when } from "../../lib/email-api"

const Tile = ({ label, value, detail }: { label: string; value: React.ReactNode; detail?: string }) => (
  <Container className="flex flex-col gap-y-1 px-5 py-4">
    <Text size="small" leading="compact" className="text-ui-fg-subtle">
      {label}
    </Text>
    <span className="text-ui-fg-base text-2xl font-semibold tabular-nums">{value}</span>
    {detail && (
      <Text size="xsmall" leading="compact" className="text-ui-fg-subtle">
        {detail}
      </Text>
    )}
  </Container>
)

const Field = ({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) => (
  <div className="flex flex-col gap-y-1">
    <Label size="small" weight="plus">
      {label}
    </Label>
    {children}
    {hint && (
      <Text size="xsmall" className="text-ui-fg-subtle">
        {hint}
      </Text>
    )}
  </div>
)

const STATUS_COLOR = { active: "blue", recovered: "green", stopped: "grey" } as const
const STOP_LABEL: Record<string, string> = {
  completed: "Ordered",
  ordered: "Ordered another way",
  max_reminders: "Both reminders sent",
  send_failed: "Sending failed 3 times",
  suppressed: "Unsubscribed",
  reminders_off: "Reminders turned off",
  no_marketing_consent: "No confirmed marketing consent",
  unavailable: "An item is unavailable",
  crypto_locked: "Crypto payment in progress",
  no_age_record: "No valid 21+ record",
  order_canceled: "Order was canceled",
  order_unpaid: "Order not paid within 30 days",
}

const PAGE = 50

const AbandonedCartsPage = () => {
  const queryClient = useQueryClient()
  const settingsQuery = useQuery({ queryKey: ["email-settings"], queryFn: getSettings })
  const [offset, setOffset] = useState(0)
  const list = useQuery({ queryKey: ["abandoned-carts", offset], queryFn: () => getAbandoned(offset, PAGE) })

  // An action (approve, fulfil, delete ...) can empty the page staff are on: step back so the rows that remain show.
  useEffect(() => {
    if (list.data?.carts.length !== undefined) {
      const back = offsetAfterEmptyPage(offset, list.data?.carts.length, list.data?.count, PAGE)
      if (back !== null) setOffset(back)
    }
  }, [list.data?.carts.length, list.data?.count, offset])
  const [draft, setDraft] = useState<LifecycleSettings | null>(null)
  useEffect(() => {
    if (settingsQuery.data) setDraft(settingsQuery.data.settings)
  }, [settingsQuery.data])

  const save = useMutation({
    mutationFn: (patch: Partial<LifecycleSettings>) => saveSettings(patch),
    onSuccess: () => {
      toast.success("Saved")
      queryClient.invalidateQueries({ queryKey: ["email-settings"] })
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const readiness = settingsQuery.data?.readiness
  const stats = list.data?.stats

  return (
    <div className="flex flex-col gap-y-3">
      <Container className="px-6 py-4">
        <Heading level="h1">Abandoned carts</Heading>
        <Text size="small" className="text-ui-fg-subtle">
          Reminds people who left items in a checkout with an email address: once after the first delay, once more after the
          second, never more than two per cart. It stops when the cart is ordered, the address unsubscribed, an item is
          unavailable or a crypto payment holds the cart. The checkout funnel (visits to purchases) is on the{" "}
          <Link to="/visitors" className="text-ui-fg-interactive underline">
            Visitors page
          </Link>
          .
        </Text>
      </Container>

      {(settingsQuery.error || list.error) && (
        <Alert variant="error">{((settingsQuery.error || list.error) as Error).message}</Alert>
      )}

      {list.data && <Alert variant={list.data.reconcile_failed ? "warning" : "info"}>
        {list.data.reconcile_failed ? "The scheduled recovery check failed or has not finished. Figures may be stale. " : "Recovery figures update in the scheduled job. "}
        {list.data.recovery_checked_at ? `Last successful check: ${when(list.data.recovery_checked_at)}.` : "No successful scheduled check recorded yet."}
      </Alert>}
      {readiness && !readiness.sends_real_email && (
        <Alert variant="warning">
          {readiness.provider === "none"
            ? "Email is switched off (EMAIL_PROVIDER=none): nothing is sent."
            : "Email goes to the server log only (EMAIL_PROVIDER=local): no real email is sent."}
        </Alert>
      )}
      {readiness?.marketing_blocked && (
        <Alert variant="warning">
          Reminder email is blocked in production until: {readiness.marketing_blockers.join("; ")}. The footer must carry the
          licence number and required statements (BPC 26151) and the business postal address.
        </Alert>
      )}

      <Container className="divide-y p-0">
        <div className="px-6 py-4">
          <Heading level="h2">Settings</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            Off until the owner confirms (docs/owner-decisions.md). Switching it on only reminds carts that change after
            that moment, so no backlog is emailed.
          </Text>
        </div>
        {!draft ? (
          <div className="px-6 py-4">
            <Text size="small">Loading...</Text>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-6 px-6 py-4 md:grid-cols-2">
              <div className="flex items-center gap-x-3">
                <Switch
                  id="abandoned-enabled"
                  checked={draft.abandoned_enabled}
                  onCheckedChange={(v) => setDraft({ ...draft, abandoned_enabled: v })}
                />
                <Label htmlFor="abandoned-enabled" size="small">
                  Send abandoned-cart reminders
                </Label>
              </div>
              <div className="flex items-center gap-x-3">
                <Switch
                  id="abandoned-optin"
                  checked={draft.abandoned_require_opt_in}
                  onCheckedChange={(v) => setDraft({ ...draft, abandoned_require_opt_in: v })}
                />
                <Label htmlFor="abandoned-optin" size="small">
                  Only people who confirmed marketing email (default)
                </Label>
              </div>
              <div className="flex items-center gap-x-3 md:col-span-2">
                <Switch
                  id="reorder-enabled"
                  checked={draft.reorder_reminders_enabled}
                  onCheckedChange={(v) => setDraft({ ...draft, reorder_reminders_enabled: v })}
                />
                <Label htmlFor="reorder-enabled" size="small">
                  Send "running low?" reorder reminders (marketing: confirmed subscribers only, off by default)
                </Label>
              </div>
              <Field label="First reminder after (hours idle)" hint="4 to 168. Default 24.">
                <Input
                  type="number"
                  min={4}
                  max={168}
                  value={draft.abandoned_first_delay_hours}
                  onChange={(e) => setDraft({ ...draft, abandoned_first_delay_hours: Number(e.target.value) })}
                />
              </Field>
              <Field label="Second reminder after (hours idle)" hint="At least 12 hours after the first. Default 72.">
                <Input
                  type="number"
                  min={16}
                  max={336}
                  value={draft.abandoned_second_delay_hours}
                  onChange={(e) => setDraft({ ...draft, abandoned_second_delay_hours: Number(e.target.value) })}
                />
              </Field>
            </div>
            <div className="flex items-center justify-between gap-3 px-6 py-4">
              <Text size="xsmall" className="text-ui-fg-subtle">
                {draft.abandoned_enabled_at ? `Switched on ${when(draft.abandoned_enabled_at)}.` : "Never switched on."}
              </Text>
              <Button
                size="small"
                isLoading={save.isPending}
                onClick={() =>
                  save.mutate({
                    abandoned_enabled: draft.abandoned_enabled,
                    abandoned_require_opt_in: draft.abandoned_require_opt_in,
                    abandoned_first_delay_hours: draft.abandoned_first_delay_hours,
                    abandoned_second_delay_hours: draft.abandoned_second_delay_hours,
                    reorder_reminders_enabled: draft.reorder_reminders_enabled,
                  })
                }
              >
                Save settings
              </Button>
            </div>
          </>
        )}
      </Container>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Tile label="Carts reminded" value={stats?.reminded ?? "-"} detail={stats ? `${stats.emails_sent} emails sent` : undefined} />
        <Tile
          label="Recovered"
          value={stats?.recovered ?? "-"}
          detail={stats ? `${stats.recovery_rate_percent}% of reminded carts` : undefined}
        />
        <Tile
          label="Recovered sales"
          value={stats ? money(stats.recovered_value_cents, "usd") : "-"}
          detail="Item subtotal of PAID, not canceled orders from reminded carts"
        />
        <Tile label="Still open" value={stats?.active ?? "-"} detail={stats ? `${stats.stopped} stopped` : undefined} />
      </div>

      <Container className="divide-y p-0">
        <div className="px-6 py-4">
          <Heading level="h2">Reminded carts</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            Addresses are masked. Newest first.
          </Text>
        </div>
        {list.isLoading ? (
          <div className="px-6 py-4">
            <Text size="small">Loading...</Text>
          </div>
        ) : !list.data?.carts.length ? (
          <div className="px-6 py-4">
            <Text size="small" className="text-ui-fg-subtle">
              No reminders have been sent yet.
            </Text>
          </div>
        ) : (
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>Customer</Table.HeaderCell>
                <Table.HeaderCell>Items</Table.HeaderCell>
                <Table.HeaderCell>Cart value</Table.HeaderCell>
                <Table.HeaderCell>Reminders</Table.HeaderCell>
                <Table.HeaderCell>Last sent</Table.HeaderCell>
                <Table.HeaderCell>Status</Table.HeaderCell>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {list.data.carts.map((c) => (
                <Table.Row key={c.id}>
                  <Table.Cell>{c.email}</Table.Cell>
                  <Table.Cell className="tabular-nums">{c.items}</Table.Cell>
                  <Table.Cell className="tabular-nums">{money(c.value_cents, c.currency_code)}</Table.Cell>
                  <Table.Cell className="tabular-nums">{c.reminders_sent}</Table.Cell>
                  <Table.Cell>{when(c.last_reminder_at)}</Table.Cell>
                  <Table.Cell>
                    <Badge size="2xsmall" color={STATUS_COLOR[c.status]}>
                      {c.status === "recovered"
                        ? `Recovered ${money(c.recovered_value_cents ?? 0, c.currency_code)}`
                        : c.status === "stopped"
                          ? (STOP_LABEL[c.stop_reason ?? ""] ?? "Stopped")
                          : c.stop_reason
                            ? `Open: ${STOP_LABEL[c.stop_reason] ?? c.stop_reason}`
                            : "Open"}
                    </Badge>
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        )}
        {list.data && list.data.count > PAGE ? (
          <Table.Pagination
            count={list.data.count}
            pageSize={PAGE}
            pageIndex={Math.floor(offset / PAGE)}
            pageCount={Math.max(1, Math.ceil(list.data.count / PAGE))}
            canPreviousPage={offset > 0}
            canNextPage={offset + PAGE < list.data.count}
            previousPage={() => setOffset(Math.max(0, offset - PAGE))}
            nextPage={() => setOffset(offset + PAGE)}
          />
        ) : null}
      </Container>
    </div>
  )
}

export const config = defineRouteConfig({
  label: "Abandoned carts",
  icon: ShoppingCart,
  nested: "/promotions",
  rank: 5,
})

export default AbandonedCartsPage
