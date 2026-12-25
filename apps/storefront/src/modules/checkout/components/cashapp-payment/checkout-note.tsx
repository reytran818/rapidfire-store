import type { HttpTypes } from "@medusajs/types"
import { Text } from "@modules/common/components/ui"
import type { CashAppSessionData } from "./types"
import { formatPayBy, formatUsd } from "./utils"

/**
 * The last checkout step with Cash App, before the order is placed: what comes next and the amount. The cashtag, the QR
 * code and "Open Cash App" come with the order (`CashAppOrderPayment`): money sent from here would belong to no order.
 */
export const CashAppCheckoutNote = ({ paymentSession }: { paymentSession: HttpTypes.StorePaymentSession }) => {
  const data = paymentSession.data as unknown as Partial<CashAppSessionData>
  if (!data?.cashtag || !data.reference || !data.amount || !data.pay_url) {
    return (
      <Text className="text-small-regular text-danger" role="alert">
        Cash App is not available right now. Please choose another payment method.
      </Text>
    )
  }
  const payBy = formatPayBy(data.expires_at)
  return (
    <div className="flex min-w-0 flex-col gap-y-2" data-testid="cashapp-checkout-note">
      <Text className="text-fg">
        Place your order first. The next page shows how to send {formatUsd(data.amount)} in Cash App.
      </Text>
      <Text className="text-small-regular text-fg-muted">
        We confirm every payment by hand and ship once it arrives.
        {payBy && ` Pay by ${payBy}. Unpaid orders are canceled after that.`}
      </Text>
    </div>
  )
}
