import { formatOrderDate } from "@lib/util/order-date"
import ActionButton from "@modules/design/components/action-button"
import Panel from "@modules/design/components/panel"
import SectionHeading from "@modules/design/components/section-heading"
import { useMemo } from "react"

import Thumbnail from "@modules/products/components/thumbnail"
import { convertToLocale } from "@lib/util/money"
import { HttpTypes } from "@medusajs/types"
import { lineQuantity } from "@lib/util/order-paging"
import ReorderButton from "@modules/personal/reorder-button"

type OrderCardProps = {
  order: HttpTypes.StoreOrder
  primary: boolean
}

const OrderCard = ({ order, primary }: OrderCardProps) => {
  const numberOfLines = useMemo(() => {
    return (
      order.items?.reduce((acc, item) => {
        return acc + lineQuantity(item)
      }, 0) ?? 0
    )
  }, [order])

  const numberOfProducts = useMemo(() => {
    return order.items?.length ?? 0
  }, [order])

  return (
    <Panel as="article" className="grid gap-4 border-t border-t-hairline-strong p-4 small:p-6" data-testid="order-card">
      <SectionHeading title={<>Order #<span data-testid="order-display-id">{order.display_id}</span></>} />
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-2 text-note text-fg-muted">
        <span data-testid="order-created-at">
          {formatOrderDate(order.created_at)}
        </span>
        <strong className="text-fg" data-testid="order-amount">
          {convertToLocale({
            amount: order.total,
            currency_code: order.currency_code,
          })}
        </strong>
        <span>{`${numberOfLines} ${
          numberOfLines > 1 ? "items" : "item"
        }`}</span>
      </div>
      <div className="grid grid-cols-2 gap-4 small:grid-cols-4">
        {order.items?.slice(0, 3).map((i) => {
          return (
            <div
              key={i.id}
              className="flex min-w-0 flex-col gap-2"
              data-testid="order-item"
            >
              <Thumbnail thumbnail={i.thumbnail} images={[]} size="square" sizes="(min-width: 768px) 220px, 45vw" />
              <div className="text-note">
                <span
                  className="text-ui-fg-base font-semibold"
                  data-testid="item-title"
                >
                  {i.title}
                </span>
                <span className="ml-2">x</span>
                <span data-testid="item-quantity">{lineQuantity(i)}</span>
              </div>
            </div>
          )
        })}
        {numberOfProducts > 3 && (
          <div className="w-full h-full flex flex-col items-center justify-center">
            <span className="text-small-regular text-ui-fg-base">
              + {numberOfProducts - 3}
            </span>
            <span className="text-small-regular text-ui-fg-base">more</span>
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3 border-t border-hairline pt-4">
        <ActionButton href={`/account/orders/details/${order.id}`} data-testid="order-details-link" variant={primary ? "primary" : "outline"}>
          View order
        </ActionButton>
        <ReorderButton orderId={order.id} displayId={order.display_id} placedAt={order.created_at} variant="outline" />
      </div>
    </Panel>
  )
}

export default OrderCard
