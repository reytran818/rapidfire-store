import { formatStock } from "../../lib/inventory/weight"
import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { AdminProduct, DetailWidgetProps } from "@medusajs/framework/types"
import { Badge, Container, Heading, Text } from "@medusajs/ui"
import { useQuery } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { SeriesChart } from "../routes/buying/components/series-chart"
import { CONFIDENCE_COLOR, formatCover, formatWeekly, getProductForecast } from "../routes/buying/forecast-api"

// Restock forecast for this product: one block per inventory item it draws on
// (one for shared pools), with the plain-language reason and the weekly series.
const ProductForecastWidget = ({ data: product }: DetailWidgetProps<AdminProduct>) => {
  const { data, isLoading, error } = useQuery({
    queryKey: ["product-forecast", product.id],
    queryFn: () => getProductForecast(product.id),
  })

  return (
    <Container className="divide-y p-0">
      <div className="flex items-center justify-between px-6 py-4">
        <Heading level="h2">Restock forecast</Heading>
        <Link to="/buying" className="text-ui-fg-interactive txt-compact-small hover:underline">
          Buying page
        </Link>
      </div>
      {isLoading && (
        <Text size="small" className="px-6 py-4 text-ui-fg-subtle">
          Loading...
        </Text>
      )}
      {error && (
        <Text size="small" className="px-6 py-4 text-ui-fg-error">
          {(error as Error).message}
        </Text>
      )}
      {data && data.items.length === 0 && (
        <Text size="small" className="px-6 py-4 text-ui-fg-subtle">
          No forecast: the product is not published or does not track stock.
        </Text>
      )}
      {data?.items.map((item) => (
        <div key={item.inventory_item_id} className="flex flex-col gap-y-3 px-6 py-4">
          <div className="flex flex-wrap items-center gap-2">
            {data.items.length > 1 && (
              <Text size="small" weight="plus">
                {item.item_title}
              </Text>
            )}
            <Badge size="2xsmall" color={CONFIDENCE_COLOR[item.confidence]}>
              {item.confidence} confidence
            </Badge>
            {item.needs_reorder && (
              <Badge size="2xsmall" color="red">
                reorder now
              </Badge>
            )}
            {item.flags
              .filter((f) => ["dead_stock", "slow_mover", "rising", "falling", "out_of_stock"].includes(f))
              .map((f) => (
                <Badge key={f} size="2xsmall" color="grey">
                  {f.replace(/_/g, " ")}
                </Badge>
              ))}
          </div>
          <Text size="small">{item.reason}</Text>
          <div className="grid grid-cols-4 gap-2">
            {[
              ["Available", item.unit_label === "g" ? formatStock(item.available * 2, "half_gram") : String(item.available)],
              [`Per week (${item.unit_label})`, formatWeekly(item.weekly_rate)],
              ["Days left", formatCover(item.days_of_cover)],
              ["Order", item.suggested_qty ? `${item.suggested_qty} ${item.unit_label}` : "-"],
            ].map(([label, value]) => (
              <div key={label}>
                <Text size="xsmall" className="text-ui-fg-subtle">
                  {label}
                </Text>
                <Text size="small" weight="plus" className="tabular-nums">
                  {value}
                </Text>
              </div>
            ))}
          </div>
          <SeriesChart series={item.weekly_series} height={40} />
          <details>
            <summary className="cursor-pointer txt-compact-small text-ui-fg-subtle">How this was worked out</summary>
            <ol className="mt-2 list-decimal space-y-1 pl-5">
              {item.reasoning.map((line, i) => (
                <li key={i}>
                  <Text size="xsmall" className="text-ui-fg-subtle">
                    {line}
                  </Text>
                </li>
              ))}
            </ol>
          </details>
        </div>
      ))}
    </Container>
  )
}

export const config = defineWidgetConfig({
  zone: "product.details.side.after",
})

export default ProductForecastWidget
