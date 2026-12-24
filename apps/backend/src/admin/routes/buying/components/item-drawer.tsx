import { formatStock } from "../../../../lib/inventory/weight"
import { Badge, Drawer, Text } from "@medusajs/ui"
import { Link } from "react-router-dom"
import { CONFIDENCE_COLOR, type ForecastItem, formatCover, formatWeekly } from "../forecast-api"
import { SeriesChart } from "./series-chart"

const Stat = ({ label, value }: { label: string; value: string | number }) => (
  <div className="flex flex-col">
    <Text size="xsmall" className="text-ui-fg-subtle">
      {label}
    </Text>
    <Text size="small" weight="plus" className="tabular-nums">
      {value}
    </Text>
  </div>
)

export const ItemDetails = ({ item }: { item: ForecastItem }) => (
  <div className="flex flex-col gap-y-4">
    <div className="flex flex-wrap items-center gap-2">
      <Badge size="2xsmall" color={CONFIDENCE_COLOR[item.confidence]}>
        {item.confidence} confidence
      </Badge>
      {item.flags.map((f) => (
        <Badge key={f} size="2xsmall" color="grey">
          {f.replace(/_/g, " ")}
        </Badge>
      ))}
    </div>
    <Text size="small">{item.reason}</Text>
    <div className="grid grid-cols-3 gap-3">
      <Stat label={`Available (${item.unit_label})`} value={item.unit_label === "g" ? formatStock(item.available * 2, "half_gram") : item.available} />
      <Stat label={`Per week (${item.unit_label})`} value={formatWeekly(item.weekly_rate)} />
      <Stat label="Days of cover" value={formatCover(item.days_of_cover)} />
      <Stat label="Lead time" value={`${item.lead_time_days} d`} />
      <Stat label="Suggested" value={`${item.suggested_qty} ${item.unit_label}`} />
      <Stat label="Sold (paid)" value={`${item.units_sold} ${item.unit_label} in ${item.paid_orders} order${item.paid_orders === 1 ? "" : "s"}`} />
    </div>
    {!!item.removed_quantity && <Text size="small">Removed, excluded from sales: {item.removed_quantity} {item.unit_label}</Text>}
    <div>
      <Text size="xsmall" className="mb-1 text-ui-fg-subtle">
        {item.unit_label === "g" ? "Grams" : "Units"} sold per week (shaded weeks had out-of-stock days)
      </Text>
      <SeriesChart series={item.weekly_series} />
    </div>
    <div>
      <Text size="small" weight="plus" className="mb-1">
        How this was worked out
      </Text>
      <ol className="list-decimal space-y-1 pl-5">
        {item.reasoning.map((line, i) => (
          <li key={i}>
            <Text size="small" className="text-ui-fg-subtle">
              {line}
            </Text>
          </li>
        ))}
      </ol>
    </div>
  </div>
)

export const ItemDrawer = ({ item, onClose }: { item: ForecastItem | null; onClose: () => void }) => (
  <Drawer open={item !== null} onOpenChange={(open) => !open && onClose()}>
    <Drawer.Content>
      {item && (
        <>
          <Drawer.Header>
            <Drawer.Title>{item.product_title}</Drawer.Title>
            <Drawer.Description>
              {[item.item_title !== item.product_title ? item.item_title : null, item.brand, item.sku].filter(Boolean).join(" · ")}
            </Drawer.Description>
          </Drawer.Header>
          <Drawer.Body className="overflow-y-auto">
            <ItemDetails item={item} />
            <div className="mt-6">
              <Link to={`/products/${item.product_id}`} className="text-ui-fg-interactive txt-compact-small hover:underline">
                Open product
              </Link>
            </div>
          </Drawer.Body>
        </>
      )}
    </Drawer.Content>
  </Drawer>
)
