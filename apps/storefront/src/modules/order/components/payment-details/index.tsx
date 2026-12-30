import { Container, Heading, Text } from "@modules/common/components/ui"

import {
  isCashAppProvider,
  isCrypto,
  isOctoPayProvider,
  isStripeLike,
  paymentInfoMap,
} from "@lib/constants"
import { convertToLocale } from "@lib/util/money"
import { formatOrderDateTime } from "@lib/util/order-date"
import { livePayment } from "@modules/checkout/components/cashapp-payment/utils"
import { HttpTypes } from "@medusajs/types"
import { CreditCard } from "@medusajs/icons"

type PaymentDetailsProps = {
  order: HttpTypes.StoreOrder
}

type PaymentData = Record<string, unknown>

type OrderPayment = NonNullable<
  NonNullable<HttpTypes.StoreOrder["payment_collections"]>[number]["payments"]
>[number]

const text = (value: unknown): string | null =>
  typeof value === "string" && value ? value : null

const number = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null

const humanize = (value: string) => {
  const spaced = value.split("_").join(" ")
  return spaced.slice(0, 1).toUpperCase() + spaced.slice(1)
}

const providerTitle = (providerId: string) =>
  paymentInfoMap[providerId]?.title ??
  humanize(providerId.replace(/^pp_/, "").replace(/_/g, " "))

/** Where the money stands, from what Medusa recorded on the payment. */
const paymentStatus = (
  payment: OrderPayment,
  collectionStatus?: string,
  cancelled?: string | null
) => {
  if (cancelled) return cancelled
  const captured = (payment as { captured_at?: string | null }).captured_at

  const paidAt = formatOrderDateTime(captured)
  if (paidAt) {
    return `Paid ${paidAt}`
  }

  if (collectionStatus === "completed") {
    return "Paid"
  }

  if (collectionStatus === "authorized") {
    // Cash App is sent by hand: "authorized" means only that the order was accepted, not that money moved.
    if (isCashAppProvider(payment.provider_id)) return "Check the Cash App status above"
    return "Authorized, waiting to be captured"
  }

  if (collectionStatus) {
    return humanize(collectionStatus)
  }

  return null
}

const CryptoDetails = ({ data }: { data: PaymentData }) => {
  const symbol = text(data.symbol)
  const amount = text(data.amount_display)
  const chain = text(data.chain)
  const tx = (data.tx ?? null) as {
    hash?: string
    status?: string
    confirmations?: number
    required?: number
  } | null
  const explorer = text(data.explorer_tx_url)
  const hash = text(tx?.hash)
  const confirmations = number(tx?.confirmations)
  const required = number(tx?.required ?? data.required_confirmations)
  const txLink =
    hash && explorer && explorer.startsWith("https://")
      ? `${explorer}${hash}`
      : null

  return (
    <div className="flex flex-col gap-y-1" data-testid="crypto-payment-details">
      {amount && symbol && (
        <Text className="txt-medium text-ui-fg-subtle">
          {amount} {symbol}
          {chain ? ` on ${chain}` : ""}
        </Text>
      )}
      {hash ? (
        <Text className="txt-medium text-ui-fg-subtle break-all">
          Transaction:{" "}
          {txLink ? (
            <a
              href={txLink}
              target="_blank"
              rel="noreferrer"
              className="underline"
              data-testid="crypto-tx-link"
            >
              {hash}
            </a>
          ) : (
            <span data-testid="crypto-tx-hash">{hash}</span>
          )}
        </Text>
      ) : (
        <Text className="txt-medium text-ui-fg-subtle">
          Transaction: waiting for it to appear on chain
        </Text>
      )}
      {tx?.status && (
        <Text className="txt-medium text-ui-fg-subtle" data-testid="crypto-tx-status">
          Chain status: {humanize(tx.status)}
          {confirmations !== null && required !== null
            ? ` (${confirmations} of ${required} confirmations)`
            : ""}
        </Text>
      )}
    </div>
  )
}

const MainStoreDetails = ({ data }: { data: PaymentData }) => {
  const reference = text(data.purchase_id) ?? text(data.id)
  const state = text(data.status)

  return (
    <div className="flex flex-col gap-y-1" data-testid="octopay-payment-details">
      {state && (
        <Text className="txt-medium text-ui-fg-subtle">
          Main Store status: {humanize(state)}
        </Text>
      )}
      {reference && (
        <Text className="txt-medium text-ui-fg-subtle break-all">
          Reference: {reference}
        </Text>
      )}
    </div>
  )
}

import { cancelledPayment } from "@modules/account/components/overview/dashboard"

const PaymentDetails = ({ order }: PaymentDetailsProps) => {
  const collection = order.payment_collections?.[0]
  const payment = livePayment(collection?.payments)
  const data = (payment?.data ?? {}) as PaymentData

  return (
    <div className="original-payment-details">
      <Heading level="h2" className="flex flex-row text-3xl-regular my-6">
        Payment
      </Heading>
      <div>
        {payment && (
          <div className="original-payment-columns grid w-full gap-6 small:grid-cols-3">
            <div className="flex min-w-0 flex-col">
              <Text className="txt-medium-plus text-ui-fg-base mb-1">
                Payment method
              </Text>
              <Text
                className="txt-medium text-ui-fg-subtle"
                data-testid="payment-method"
              >
                {providerTitle(payment.provider_id)}
              </Text>
            </div>
            <div className="flex min-w-0 flex-col gap-y-1 small:col-span-2">
              <Text className="txt-medium-plus text-ui-fg-base mb-1">
                Payment details
              </Text>
              <div className="flex gap-2 txt-medium text-ui-fg-subtle items-center">
                <Container className="flex items-center min-h-7 w-fit p-2">
                  {paymentInfoMap[payment.provider_id]?.icon ?? <CreditCard />}
                </Container>
                <Text data-testid="payment-amount">
                  {isStripeLike(payment.provider_id) && data.card_last4
                    ? `**** **** **** ${String(data.card_last4)}`
                    : convertToLocale({
                        amount: payment.amount,
                        currency_code: order.currency_code,
                      })}
                </Text>
              </div>
              {paymentStatus(payment, collection?.status, cancelledPayment(order)) && (
                <Text
                  className="txt-medium text-ui-fg-subtle"
                  data-testid="payment-status"
                >
                  {paymentStatus(payment, collection?.status, cancelledPayment(order))}
                </Text>
              )}
              {isCrypto(payment.provider_id) && <CryptoDetails data={data} />}
              {isOctoPayProvider(payment.provider_id) && (
                <MainStoreDetails data={data} />
              )}
            </div>
          </div>
        )}
        {!payment && (
          <Text className="txt-medium text-ui-fg-subtle">
            We can’t show payment details yet.
          </Text>
        )}
      </div>
    </div>
  )
}

export default PaymentDetails
