import { defineRouteConfig } from "@medusajs/admin-sdk"
import { Alert, Button, Container, Heading, Input, Label, Table, Tabs, Text } from "@medusajs/ui"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { Link } from "react-router-dom"
import { AccountForm, LinksPendingAlert, LoadError, PeopleTable, StatusBadge } from "../../components/shipping-accounts/parts"
import { useStaffMe } from "../../lib/staff-api"
import { searchShippingPeople, shippingRequest, type AccountSummary, type MatchingHealth, type PersonView, SHIPPING_LINK } from "../../lib/shipping-accounts-api"

type ListResponse = { accounts: AccountSummary[]; mixed_count: number; people_count: number; default_rule: string; matching?: MatchingHealth; links_pending?: number }

const ShippingAccountsPage = () => {
  const me = useStaffMe()
  const canEdit = me.can("admin.write")
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ["shipping-accounts"], queryFn: () => shippingRequest<ListResponse>("") })
  const mixed = useQuery({ queryKey: ["shipping-accounts", "mixed"], queryFn: () => shippingRequest<{ people: PersonView[] }>("/mixed") })
  const [q, setQ] = useState("")
  const [searched, setSearched] = useState("")
  const search = useQuery({
    queryKey: ["shipping-accounts", "search", searched],
    queryFn: () => searchShippingPeople(searched),
    enabled: !!searched,
  })
  const refresh = () => qc.invalidateQueries({ queryKey: ["shipping-accounts"] })
  const active = (list.data?.accounts ?? []).filter((a) => a.status === "active")
  return (
    <Container className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <Heading>Shipping accounts</Heading>
        <Text size="small" className="text-ui-fg-subtle">
          Which carrier account each customer ships on, so a customer always ships on the same account. Customers are matched by account, email, phone or street + unit + ZIP. {list.data?.default_rule}
        </Text>
      </div>
      {list.error && <LoadError what="the shipping accounts" error={list.error} onRetry={() => list.refetch()} retrying={list.isFetching} />}
      {list.data?.matching?.message && (
        <Alert variant={list.data.matching.ready ? "warning" : "error"}>{list.data.matching.message}</Alert>
      )}
      <LinksPendingAlert count={list.data && !list.error ? list.data.links_pending ?? 0 : 0} canRepair={me.can("orders.fulfil")} onDone={refresh} />
      <Tabs defaultValue="accounts">
        <Tabs.List>
          <Tabs.Trigger value="accounts">Accounts</Tabs.Trigger>
          <Tabs.Trigger value="mixed">Mixed customers{list.data && !list.error ? ` (${list.data.mixed_count})` : ""}</Tabs.Trigger>
          <Tabs.Trigger value="search">Find a customer</Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="accounts" className="flex flex-col gap-5 pt-4">
          {list.isLoading ? (
            <Text size="small">Loading accounts...</Text>
          ) : list.error || !list.data ? (
            <Text size="small" className="text-ui-fg-subtle">The accounts could not be loaded. Use Retry above.</Text>
          ) : list.data.accounts.length === 0 ? (
            <Text size="small">No shipping accounts yet. Add the first one below.</Text>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <Table.Header>
                  <Table.Row>
                    <Table.HeaderCell>Title</Table.HeaderCell>
                    <Table.HeaderCell>Carrier</Table.HeaderCell>
                    <Table.HeaderCell>Reference</Table.HeaderCell>
                    <Table.HeaderCell>Status</Table.HeaderCell>
                    <Table.HeaderCell className="text-right">Customers</Table.HeaderCell>
                    <Table.HeaderCell className="text-right">Orders</Table.HeaderCell>
                    <Table.HeaderCell className="text-right">Mixed</Table.HeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {list.data?.accounts.map((a) => (
                    <Table.Row key={a.id}>
                      <Table.Cell>
                        <Link to={`/shipping-accounts/${a.id}`} className={SHIPPING_LINK}>
                          {a.title}
                        </Link>
                        {a.nickname ? <Text size="xsmall" className="text-ui-fg-subtle">{a.nickname}</Text> : null}
                      </Table.Cell>
                      <Table.Cell>{a.carrier}</Table.Cell>
                      <Table.Cell>{a.reference ?? ""}</Table.Cell>
                      <Table.Cell>
                        <StatusBadge status={a.status} />
                      </Table.Cell>
                      <Table.Cell className="text-right">{a.customer_count}</Table.Cell>
                      <Table.Cell className="text-right">{a.order_count}</Table.Cell>
                      <Table.Cell className="text-right">{a.mixed_count}</Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </Table>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {me.can("reports.view") && (
              <>
                <Button size="small" variant="secondary" asChild>
                  <a href="/admin/shipping-accounts/export?kind=accounts">Download accounts CSV</a>
                </Button>
                <Button size="small" variant="secondary" asChild>
                  <a href="/admin/shipping-accounts/export?kind=assignments">Download assignments CSV</a>
                </Button>
              </>
            )}
          </div>
          <div className="flex flex-col gap-3 border-t border-ui-border-base pt-4">
            <Heading level="h2">Add an account</Heading>
            <AccountForm canEdit={canEdit} onSaved={refresh} />
          </div>
        </Tabs.Content>
        <Tabs.Content value="mixed" className="flex flex-col gap-3 pt-4">
          <Text size="small" className="text-ui-fg-subtle">
            These customers' orders went out on more than one account. Move each one to a single account; the move is logged and their next orders suggest it.
          </Text>
          {mixed.isLoading ? (
            <Text size="small">Loading...</Text>
          ) : mixed.error || !mixed.data ? (
            <LoadError what="the mixed customers" error={mixed.error} onRetry={() => mixed.refetch()} retrying={mixed.isFetching} />
          ) : (
            <PeopleTable
              people={mixed.data.people}
              accounts={active}
              canMove={canEdit}
              onChanged={refresh}
              emptyText="No mixed customers. Every customer ships on one account."
            />
          )}
        </Tabs.Content>
        <Tabs.Content value="search" className="flex flex-col gap-3 pt-4">
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              setSearched(q.trim())
            }}
          >
            <div className="flex flex-col gap-1">
              <Label htmlFor="shipping-search" size="small">
                Customer id, email, phone or order number
              </Label>
              <Input id="shipping-search" size="small" value={q} onChange={(e) => setQ(e.target.value)} className="min-w-72" />
            </div>
            <Button size="small" variant="secondary" type="submit" disabled={!q.trim()}>
              Search
            </Button>
          </form>
          {searched &&
            (search.isLoading ? (
              <Text size="small">Searching...</Text>
            ) : search.error || !search.data ? (
              <LoadError what="the search results" error={search.error} onRetry={() => search.refetch()} retrying={search.isFetching} />
            ) : (
              <PeopleTable
                people={search.data.people}
                accounts={active}
                canMove={canEdit}
                onChanged={refresh}
                emptyText="No shipped orders match. A new customer gets staff's pick."
              />
            ))}
        </Tabs.Content>
      </Tabs>
    </Container>
  )
}

export const config = defineRouteConfig({
  label: "Shipping accounts",
  nested: "/orders",
  rank: 7,
})

export default ShippingAccountsPage
