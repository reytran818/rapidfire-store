import type { HttpTypes } from "@medusajs/types"
import type { ReactNode } from "react"
import { convertToLocale } from "@lib/util/money"
import { formatOrderDate } from "@lib/util/order-date"
import { lineQuantity } from "@lib/util/order-paging"
import Sticker from "@modules/common/icons/sticker"
import ActionButton from "@modules/design/components/action-button"
import ReorderButton from "@modules/personal/reorder-button"
import Thumbnail from "@modules/products/components/thumbnail"
import { orderState, type StepState } from "../overview/dashboard"

type ReceiptProps = {
  order: HttpTypes.StoreOrder
  hero?: boolean
  tracking?: ReactNode
  list?: boolean
  primary?: boolean
}

function Progress({ states }: { states: StepState[] }) {
  return (
    <ol className="rf-receipt-steps" aria-label="Order progress">
      {["Placed", "Paid", "Shipped", "Delivered"].map((label, i) => (
        <li key={label} data-complete={states[i] === "done"} data-partial={states[i] === "partly"}>
          {label}
          {states[i] === "partly" && <span className="rf-receipt-step-note" aria-hidden="true">Partly</span>}
          <span className="sr-only">{states[i] === "done" ? " complete" : states[i] === "partly" ? " partly complete" : " not confirmed"}</span>
        </li>
      ))}
    </ol>
  )
}

export function Receipt({ order, hero, tracking, list, primary }: ReceiptProps) {
  const { title, payment, states } = orderState(order)
  const lines = order.items ?? []
  const count = lines.reduce((sum, line) => sum + lineQuantity(line), 0)
  const Heading = hero || list ? "h2" : "h3"

  return (
    <article className={`rf-receipt${hero ? " rf-receipt-feature" : ""}`} data-testid={list ? "order-card" : "order-wrapper"} data-value={order.id}>
      <div className="rf-receipt-heading">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-note">
          {hero && <Sticker shape="receipt" size={20} />}
          <strong>
            Order <span data-testid="order-id" data-value={order.display_id}>#<span data-testid="order-display-id">{order.display_id}</span></span>
          </strong>
          <span data-testid="order-created-date"><span data-testid="order-created-at">{formatOrderDate(order.created_at)}</span></span>
        </div>
        <Heading className="font-display">{title}</Heading>
        {payment !== title && <p className="text-note">{payment}</p>}
        {hero && <Progress states={states} />}
      </div>
      <div className="rf-receipt-body">
        {lines.length > 0 && (
          <ul className="rf-receipt-photos">
            {lines.slice(0, 3).map((line) => (
              <li key={line.id} className="rf-receipt-line" data-testid="order-item">
                <Thumbnail thumbnail={line.thumbnail} size="square" alt="" sizes={hero ? "(min-width: 768px) 112px, 24vw" : "64px"} />
                <span className={list ? "text-note" : "sr-only"}>
                  <span data-testid="item-title">{line.title}</span> × <span data-testid="item-quantity">{lineQuantity(line)}</span>
                </span>
              </li>
            ))}
            {lines.length > 3 && <li className="text-note">+{lines.length - 3} more</li>}
          </ul>
        )}
        <div className="rf-receipt-total">
          {count > 0 && <span className="text-note text-fg-muted">{count} {count === 1 ? "item" : "items"}</span>}
          <strong data-testid="order-amount">
            {convertToLocale({ amount: order.total, currency_code: order.currency_code })}
          </strong>
        </div>
      </div>
      <div className="rf-receipt-actions">
        <ActionButton href={`/account/orders/details/${order.id}`} variant={hero || primary ? "primary" : "outline"} data-testid={list ? "order-details-link" : "open-order-button"}>
          View order
        </ActionButton>
        <ReorderButton label={list ? undefined : "Buy all again"} orderId={order.id} displayId={order.display_id} placedAt={order.created_at} variant="outline" />
        {tracking}
      </div>
    </article>
  )
}

export default function OrderCard({ order, primary }: { order: HttpTypes.StoreOrder; primary: boolean }) {
  return <Receipt order={order} primary={primary} list />
}
