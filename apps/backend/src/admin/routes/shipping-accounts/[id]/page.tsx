import { Alert, Badge, Container, Heading, Table, Text } from "@medusajs/ui"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Link, useParams } from "react-router-dom"
import { AccountForm, LoadError, PeopleTable, StatusBadge } from "../../../components/shipping-accounts/parts"
import { useStaffMe } from "../../../lib/staff-api"
import { BASIS_TEXT, day, orderLabel, shippingRequest, type AccountSummary, type AssignmentView, type PersonView, SHIPPING_LINK } from "../../../lib/shipping-accounts-api"

type DetailResponse = {
  account: AccountSummary
  orders: AssignmentView[]
  customers: PersonView[]
  to_reassign: number
  other_accounts: Array<{ id: string; title: string; carrier: string }>
}

// One account: edit it, its customers (each clickable, with a move action) and its orders. Retiring lists the
// customers still on it; each is moved explicitly.
const ShippingAccountDetailPage = () => {
  const { id = "" } = useParams()
  const me = useStaffMe()
  const canEdit = me.can("admin.write")
  const qc = useQueryClient()
  const { data, error, isLoading, isFetching, refetch } = useQuery({ queryKey: ["shipping-accounts", "account", id], queryFn: () => shippingRequest<DetailResponse>(`/accounts/${id}`) })
  const refresh = () => qc.invalidateQueries({ queryKey: ["shipping-accounts"] })
  if (isLoading) return <Container><Text size="small">Loading...</Text></Container>
  if (error || !data) return <Container><LoadError what="this shipping account" error={error} onRetry={() => refetch()} retrying={isFetching} /></Container>
  const a = data.account
  const stillOn = data.customers.filter((c) => c.current_on_this)
  const others = data.customers.filter((c) => !c.current_on_this)
  const targets = data.other_accounts.map((o) => ({ ...o, status: "active" }))
  return (
    <div className="flex flex-col gap-3">
      <Container className="flex flex-col gap-3">
        <Link to="/shipping-accounts" className={`${SHIPPING_LINK} txt-compact-small`}>
          All shipping accounts
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <Heading>{a.title}</Heading>
          <StatusBadge status={a.status} />
        </div>
        <Text size="small" className="text-ui-fg-subtle">
          {a.carrier}
          {a.nickname ? `, ${a.nickname}` : ""}
          {a.reference ? `, ref ${a.reference}` : ""}. {a.customer_count} customers, {a.order_count} orders.
        </Text>
        {a.status === "retired" && data.to_reassign > 0 && (
          <Alert variant="warning">
            This account is retired and {data.to_reassign} customer{data.to_reassign === 1 ? "" : "s"} still ship on it. Move each one to an active account below.
          </Alert>
        )}
      </Container>
      <Container className="flex flex-col gap-3">
        <Heading level="h2">Customers on this account</Heading>
        <PeopleTable people={stillOn} accounts={targets} canMove={canEdit} onChanged={refresh} emptyText="No customer currently ships on this account." />
        {others.length > 0 && (
          <>
            <Heading level="h2">Earlier customers (moved to another account)</Heading>
            <PeopleTable people={others} accounts={targets} canMove={false} onChanged={refresh} emptyText="" />
          </>
        )}
      </Container>
      <Container className="flex flex-col gap-3">
        <Heading level="h2">Orders</Heading>
        {data.orders.length === 0 ? (
          <Text size="small">No orders on this account yet.</Text>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <Table.Header>
                <Table.Row>
                  <Table.HeaderCell>Order</Table.HeaderCell>
                  <Table.HeaderCell>Customer</Table.HeaderCell>
                  <Table.HeaderCell>Assigned</Table.HeaderCell>
                  <Table.HeaderCell>Why</Table.HeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {data.orders.map((o) => (
                  <Table.Row key={o.id}>
                    <Table.Cell>
                      <Link to={`/orders/${o.order_id}`} className={SHIPPING_LINK}>
                        {orderLabel(o)}
                      </Link>
                    </Table.Cell>
                    <Table.Cell>
                      {o.customer_id ? (
                        <Link to={`/customers/${o.customer_id}`} className={SHIPPING_LINK}>
                          {o.customer_id}
                        </Link>
                      ) : (
                        "Guest"
                      )}
                    </Table.Cell>
                    <Table.Cell>{day(o.created_at)}</Table.Cell>
                    <Table.Cell>
                      <Text size="small">{BASIS_TEXT[o.match_basis] ?? o.match_basis}</Text>
                      {o.is_override && (
                        <Badge size="2xsmall" color="orange">
                          Override: {o.reason}
                        </Badge>
                      )}
                    </Table.Cell>
                  </Table.Row>
                ))}
              </Table.Body>
            </Table>
          </div>
        )}
      </Container>
      <Container className="flex flex-col gap-3">
        <Heading level="h2">Edit account</Heading>
        <AccountForm
          key={`${a.id}-${a.status}-${a.title}`}
          accountId={a.id}
          canEdit={canEdit}
          initial={{ title: a.title, carrier: a.carrier, nickname: a.nickname ?? "", reference: a.reference ?? "", notes: a.notes ?? "", status: a.status }}
          onSaved={refresh}
        />
      </Container>
    </div>
  )
}

export default ShippingAccountDetailPage
