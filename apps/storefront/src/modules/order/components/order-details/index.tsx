import { formatOrderDate } from "@lib/util/order-date"
import { HttpTypes } from "@medusajs/types"
import { Text } from "@modules/common/components/ui"
import Sticker from "@modules/common/icons/sticker"
import { isCashApp, livePayment } from "@modules/checkout/components/cashapp-payment/utils"

type OrderDetailsProps = {
  order: HttpTypes.StoreOrder
  showStatus?: boolean
}

export function OrderReference({ displayId }: { displayId: HttpTypes.StoreOrder["display_id"] }) {
  return (
    <p className="flex min-w-0 items-start gap-2 text-note">
      <Sticker shape="receipt" size={18} className="shrink-0" />
      <span>
        Order number: <strong data-testid="order-id">{displayId}</strong>
      </span>
    </p>
  )
}

const OrderDetails = ({ order, showStatus }: OrderDetailsProps) => {
  const formatStatus = (str: string) => {
    const formatted = str.split("_").join(" ")

    return formatted.slice(0, 1).toUpperCase() + formatted.slice(1)
  }

  return (
    <div className="original-order-details">
      <Text>
        Order updates go to{" "}
        <span
          className="text-ui-fg-medium-plus font-semibold"
          data-testid="order-email"
        >
          {order.email}
        </span>
        .
      </Text>
      <Text className="mt-2">
        Order date:{" "}
        <span data-testid="order-date">
          {formatOrderDate(order.created_at)}
        </span>
      </Text>
      {showStatus && (
        <div className="mt-4 grid gap-2 text-note">
          <Text>
            Order status:{" "}
            <strong data-testid="order-status">{formatStatus(order.fulfillment_status)}</strong>
          </Text>
          <Text>
            Payment status:{" "}
            <strong data-testid="order-payment-status">
              {order.payment_status === "authorized" && isCashApp(livePayment(order.payment_collections?.[0]?.payments)?.provider_id)
                ? "Waiting for your payment"
                : formatStatus(order.payment_status)}
            </strong>
          </Text>
        </div>
      )}
    </div>
  )
}

export default OrderDetails
