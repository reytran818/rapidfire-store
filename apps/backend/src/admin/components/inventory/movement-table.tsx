import { formatStock } from "../../../lib/inventory/weight"
import { Badge, Table, Text } from "@medusajs/ui"
import { dateTime, type Movement, signed } from "../../lib/inventory-api"

const REASON_COLOR: Record<string, "green" | "red" | "blue" | "orange" | "grey" | "purple"> = {
  restock_import: "green",
  stock_removed: "red",
  converted_to_product: "purple",
  unit_conversion: "blue",
  restock_rollback: "orange",
  staff_edit: "blue",
  order_reserved: "purple",
  order_fulfilled: "purple",
  order_canceled: "orange",
  reservation_released: "grey",
  return_restock: "green",
  unattributed: "red",
  mixed: "orange",
}

const Delta = ({ value, label, unit }: { value: number; label: string; unit?: string }) => (
  <span
    className={value === 0 ? "text-ui-fg-subtle" : value > 0 ? "text-ui-tag-green-text" : "text-ui-fg-error"}
    aria-label={`${label} ${value === 0 ? "unchanged" : signed(value)}`}
  >
    {unit === "g" ? `${value > 0 ? "+" : ""}${formatStock(value * 2, "half_gram")}` : value === 0 ? "0" : signed(value)}
  </span>
)

/** Ledger rows as a table. `showItem` adds the product/SKU column (the global page). */
export const MovementTable = ({ rows, showItem }: { rows: Movement[]; showItem: boolean }) => (
  <div role="region" aria-label="Table, scrollable" tabIndex={0} className="overflow-x-auto">
    <Table>
      <Table.Header>
        <Table.Row>
          <Table.HeaderCell>When</Table.HeaderCell>
          {showItem && <Table.HeaderCell>Item</Table.HeaderCell>}
          <Table.HeaderCell>What happened</Table.HeaderCell>
          <Table.HeaderCell className="text-right">In stock</Table.HeaderCell>
          <Table.HeaderCell className="text-right">Reserved</Table.HeaderCell>
          <Table.HeaderCell>Who / link</Table.HeaderCell>
        </Table.Row>
      </Table.Header>
      <Table.Body>
        {rows.map((m) => (
          <Table.Row key={m.id} className="align-top">
            <Table.Cell className="whitespace-nowrap">{dateTime(m.created_at)}</Table.Cell>
            {showItem && (
              <Table.Cell className="min-w-[220px] whitespace-normal">
                {m.products[0] ? (
                  <a className="text-ui-fg-base underline" href={`/app/products/${m.products[0].id}`}>
                    {m.products[0].title}
                  </a>
                ) : (
                  <Text size="small">{m.item_title ?? m.inventory_item_id}</Text>
                )}
                <Text size="xsmall" className="text-ui-fg-subtle">
                  {m.sku ?? m.inventory_item_id}
                  {m.products.length > 1 ? " · shared stock" : ""}
                </Text>
              </Table.Cell>
            )}
            <Table.Cell className="whitespace-normal">
              <Badge size="2xsmall" color={REASON_COLOR[m.reason] ?? "grey"}>
                {m.reason_label}
              </Badge>
              {typeof m.metadata?.removal_reason === "string" && <Text size="xsmall">{m.metadata.removal_reason.replace(/_/g, " ")}</Text>}
              {m.note && (
                <Text size="xsmall" className="mt-1 text-ui-fg-subtle">
                  {m.note}
                </Text>
              )}
            </Table.Cell>
            <Table.Cell className="whitespace-nowrap text-right tabular-nums">
              {m.unit === "g" ? formatStock(m.stocked_before * 2, "half_gram") : m.stocked_before} → {m.unit === "g" ? formatStock(m.stocked_after * 2, "half_gram") : m.stocked_after} (<Delta value={m.delta_stocked} label="stock" unit={m.unit} />)
            </Table.Cell>
            <Table.Cell className="whitespace-nowrap text-right tabular-nums">
              {m.unit === "g" ? formatStock(m.reserved_before * 2, "half_gram") : m.reserved_before} → {m.unit === "g" ? formatStock(m.reserved_after * 2, "half_gram") : m.reserved_after} (<Delta value={m.delta_reserved} label="reserved" unit={m.unit} />)
            </Table.Cell>
            <Table.Cell className="whitespace-normal">
              {m.actor && <Text size="small">{m.actor}</Text>}
              {m.order_id && (
                <a className="text-ui-fg-base underline" href={`/app/orders/${m.order_id}`}>
                  Order #{m.order_display_id ?? m.order_id}
                </a>
              )}
              {m.import_id && (
                <a className="block text-ui-fg-base underline" href="/app/restock">
                  Restock file
                </a>
              )}
              {!m.actor && !m.order_id && !m.import_id && <Text size="small" className="text-ui-fg-subtle">System</Text>}
            </Table.Cell>
          </Table.Row>
        ))}
      </Table.Body>
    </Table>
  </div>
)
