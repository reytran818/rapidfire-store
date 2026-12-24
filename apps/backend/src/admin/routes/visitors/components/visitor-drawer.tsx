import { Badge, Drawer, Text } from "@medusajs/ui"
import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { EVENT_LABELS, getVisitor, money, shortId, when } from "../visitors-api"

const Row = ({ label, value }: { label: string; value: React.ReactNode }) => (
  <div className="flex flex-col">
    <Text size="xsmall" className="text-ui-fg-subtle">
      {label}
    </Text>
    <Text size="small" weight="plus">
      {value || "-"}
    </Text>
  </div>
)

const touch = (source: string | null, medium: string | null, campaign: string | null, referrer: string | null, landing: string | null) =>
  [source && `source ${source}`, medium && `medium ${medium}`, campaign && `campaign ${campaign}`, referrer && `from ${referrer}`, landing && `landed on ${landing}`]
    .filter(Boolean)
    .join(", ") || "Direct"

export const VisitorDrawer = ({ id, onClose }: { id: string | null; onClose: () => void }) => {
  const { data, error, isLoading } = useQuery({
    queryKey: ["visitor", id],
    queryFn: () => getVisitor(id!),
    enabled: !!id,
  })
  const v = data?.visitor
  return (
    <Drawer open={!!id} onOpenChange={(open) => !open && onClose()}>
      <Drawer.Content>
        <Drawer.Header>
          <Drawer.Title>Visitor {id ? shortId(id) : ""}</Drawer.Title>
          <Drawer.Description>One browser (a first-party cookie), not necessarily one person.</Drawer.Description>
        </Drawer.Header>
        <Drawer.Body className="flex flex-col gap-y-5 overflow-y-auto">
          {isLoading && <Text size="small">Loading...</Text>}
          {error && <Text size="small" className="text-ui-fg-error">{(error as Error).message}</Text>}
          {v && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <Row label="First seen" value={when(v.first_seen_at)} />
                <Row label="Last seen" value={when(v.last_seen_at)} />
                <Row label="Sessions" value={v.session_count} />
                <Row label="Device" value={[v.device_type, v.browser, v.os].filter(Boolean).join(" · ")} />
                <Row label="Place" value={[v.city, v.region, v.country].filter(Boolean).join(", ")} />
                <Row
                  label="Customer"
                  value={
                    v.customer_id ? (
                      <Link className="text-ui-fg-interactive underline" to={`/customers/${v.customer_id}`}>
                        {v.customer_id}
                      </Link>
                    ) : (
                      "Not signed in"
                    )
                  }
                />
                <Row label="Linked" value={v.linked_at ? when(v.linked_at) : null} />
                <Row label="Device fingerprint" value={v.fingerprint_id ? `${v.fingerprint_id.slice(0, 10)}… (${data.same_device_visitors} other visitor${data.same_device_visitors === 1 ? "" : "s"} on this device)` : null} />
              </div>
              <div className="flex flex-col gap-y-1">
                <Text size="small" weight="plus">First touch</Text>
                <Text size="small">{touch(v.first_utm_source, v.first_utm_medium, v.first_utm_campaign, v.first_referrer, v.first_landing_path)}</Text>
                <Text size="small" weight="plus" className="mt-2">Last touch</Text>
                <Text size="small">{touch(v.last_utm_source, v.last_utm_medium, v.last_utm_campaign, v.last_referrer, v.last_landing_path)}</Text>
              </div>
              <div>
                <Text size="small" weight="plus" className="mb-2">
                  Timeline ({data.events.length}, newest first)
                </Text>
                <ol className="flex flex-col divide-y divide-ui-border-base rounded-lg border border-ui-border-base">
                  {data.events.map((e) => (
                    <li key={e.id} className="flex flex-col gap-y-0.5 px-3 py-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge size="2xsmall" color={e.type === "purchase" ? "green" : e.type === "login" || e.type === "signup" ? "blue" : "grey"}>
                          {EVENT_LABELS[e.type] ?? e.type}
                        </Badge>
                        <Text size="xsmall" className="text-ui-fg-subtle tabular-nums">
                          {when(e.occurred_at)}
                        </Text>
                      </div>
                      <Text size="small">
                        {e.product_title ?? e.path}
                        {e.quantity ? ` × ${e.quantity}` : ""}
                        {e.value !== null ? ` · ${money(e.value)}` : ""}
                        {e.detail ? ` · ${e.detail} results` : ""}
                      </Text>
                      {e.order_id && (
                        <Link className="text-ui-fg-interactive text-xs underline" to={`/orders/${e.order_id}`}>
                          Order {e.order_id}
                        </Link>
                      )}
                    </li>
                  ))}
                </ol>
              </div>
            </>
          )}
        </Drawer.Body>
      </Drawer.Content>
    </Drawer>
  )
}
