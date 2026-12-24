import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { AdminCustomer, DetailWidgetProps } from "@medusajs/framework/types"
import { Container, Heading, Text } from "@medusajs/ui"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { LinksPendingAlert, LoadError, MixedBadge, StatusBadge } from "../components/shipping-accounts/parts"
import { useStaffMe } from "../lib/staff-api"
import { day, shippingRequest, SHIPPING_LINK } from "../lib/shipping-accounts-api"

type CustomerView = {
  mixed: boolean
  accounts: Array<{
    account_id: string
    title: string
    carrier: string
    status: string
    orders: number
    history_orders: number
    first_at: string | null
    last_at: string | null
    in_use: boolean
    linked: boolean
  }>
  current_accounts: Array<{ id: string; title: string }>
  linked_accounts: Array<{ id: string; title: string; carrier: string; status: string }>
  links_pending?: boolean
}

// Customer page: every shipping account ever used for this customer: the assignment history (orders moved to another
// account included) together with the customer's account links, each with its order counts and dates.
const plural = (n: number) => `${n} order${n === 1 ? "" : "s"}`

/** "2 orders now, first ..., last ...", "No order now (1 earlier, moved away) ..." or "Linked, no orders yet". */
function entryText(a: CustomerView["accounts"][number]): string {
  const now = a.orders > 0 ? `${plural(a.orders)} now` : a.history_orders > 0 ? `No order now (${a.history_orders} earlier, moved away)` : "Linked, no orders yet"
  const dates = a.first_at ? `, first ${day(a.first_at)}, last ${day(a.last_at)}` : ""
  return `${now}${dates}${a.in_use ? ". Ships on it now." : ""}`
}

const CustomerShippingAccountsWidget = ({ data: customer }: DetailWidgetProps<AdminCustomer>) => {
  const me = useStaffMe()
  const qc = useQueryClient()
  const { data, error, isLoading, isFetching, refetch } = useQuery({
    queryKey: ["shipping-accounts", "customer", customer.id],
    queryFn: () => shippingRequest<CustomerView>(`/customers/${customer.id}`),
  })
  return (
    <Container className="flex flex-col gap-2">
      <Heading level="h2">Shipping accounts</Heading>
      {isLoading && <Text size="small">Loading...</Text>}
      {error && <LoadError what="the shipping accounts" error={error} onRetry={() => refetch()} retrying={isFetching} />}
      <LinksPendingAlert count={data?.links_pending ? 1 : 0} canRepair={me.can("orders.fulfil")} onDone={() => qc.invalidateQueries({ queryKey: ["shipping-accounts"] })} />
      {data && !error && data.accounts.length === 0 && (
        <Text size="small" className="text-ui-fg-subtle">No order has been put on a shipping account yet.</Text>
      )}
      {data?.mixed && <MixedBadge />}
      {data && data.current_accounts.length > 0 && (
        <Text size="small" weight="plus">
          Ships on: {data.current_accounts.map((a) => a.title).join(", ")}
        </Text>
      )}
      <ul className="flex flex-col gap-2">
        {data?.accounts.map((a) => (
          <li key={a.account_id} className="flex flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <Link to={`/shipping-accounts/${a.account_id}`} className={`${SHIPPING_LINK} txt-compact-small-plus`}>
                {a.title}
              </Link>
              <Text size="small">{a.carrier}</Text>
              <StatusBadge status={a.status} />
            </div>
            <Text size="small" className="text-ui-fg-subtle">{entryText(a)}</Text>
          </li>
        ))}
      </ul>
    </Container>
  )
}

export const config = defineWidgetConfig({
  zone: "customer.details.side.after",
})

export default CustomerShippingAccountsWidget
