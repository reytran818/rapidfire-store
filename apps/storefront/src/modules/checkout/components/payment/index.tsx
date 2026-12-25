"use client"

import CheckoutStepNumber from "../checkout-step-number"
import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { useRouteRefresh } from "@lib/revalidation/route-refresh"
import { RadioGroup } from "@headlessui/react"
import {
  hasFollowUpPaymentStep,
  isCashAppProvider,
  isCrypto,
  isOctoPayProvider,
  isSelectablePaymentProvider,
  isStripeLike,
  paymentInfoMap,
} from "@lib/constants"
import { initiatePaymentSession, setPaymentMethodPricing } from "@lib/bag/actions"
import type { PricingRules } from "@lib/data/deals"
import { CheckCircleSolid, CreditCard } from "@medusajs/icons"
import ErrorMessage from "@modules/checkout/components/error-message"
import PaymentContainer, {
  StripePaymentContainer,
} from "@modules/checkout/components/payment-container"
import Divider from "@modules/common/components/divider"
import {
  Button,
  Container,
  Heading,
  Text,
  clx,
} from "@modules/common/components/ui"
import { HttpTypes } from "@medusajs/types"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { useCallback, useEffect, useState } from "react"

const paymentHint = (providerId: string, rules?: PricingRules) => {
  if (isOctoPayProvider(providerId)) {
    return (
      <Text className="txt-small text-ui-fg-subtle pl-8">
        You will pay on a secure OctoSwitch page and come back here when it is
        done.
      </Text>
    )
  }

  if (isCashAppProvider(providerId)) {
    return (
      <Text className="txt-small text-ui-fg-subtle pl-8">
        {rules?.cashapp_fee_percent
          ? `A ${rules.cashapp_fee_percent}% Cash App processing fee is added to your total. `
          : ""}
        Place your order, then send the exact amount in Cash App. The
        instructions appear right after you order.
      </Text>
    )
  }

  if (isCrypto(providerId)) {
    return (
      <Text className="txt-small text-ui-fg-subtle pl-8">
        {rules?.crypto_discount_percent
          ? `${rules.crypto_discount_percent}% off your items when you pay with crypto. `
          : ""}
        The payment address and amount appear on the review step.
      </Text>
    )
  }

  return null
}

const Payment = ({
  stepNumber,
  cart,
  availablePaymentMethods,
  ageVerified,
  pricingRules,
}: {
  stepNumber: number
  cart: HttpTypes.StoreCart
  availablePaymentMethods: { id: string }[]
  ageVerified: boolean
  /** Which payment-method price rules are on (display only; the server prices the cart). */
  pricingRules?: PricingRules
}) => {
  // OctoSwitch only appears when pp_octopay_native is enabled on the region,
  // crypto when a pp_crypto_* provider is, and the Medusa system provider only
  // outside production.
  const paymentMethods = availablePaymentMethods.filter((method) =>
    isSelectablePaymentProvider(method.id)
  )

  const activeSession = cart.payment_collection?.payment_sessions?.find(
    (paymentSession) => paymentSession.status === "pending"
  )

  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [paymentComplete, setPaymentComplete] = useState(false)
  const searchParams = useSearchParams()
  const router = useRouter()
  const refreshRoute = useRouteRefresh()
  const pathname = usePathname()

  // OctoSwitch starts its own checkout on the review step, so choosing it does
  // not create a Medusa payment session. The choice travels in ?pm=.
  const chosenOctoPay = searchParams.get("pm")
  const [selectedPaymentMethod, setSelectedPaymentMethod] = useState(
    isOctoPayProvider(chosenOctoPay)
      ? (chosenOctoPay ?? "")
      : (activeSession?.provider_id ?? "")
  )

  // The payment step stays locked until the age attestation succeeded.
  const isOpen = searchParams.get("step") === "payment" && ageVerified

  const requests = useRequestGeneration([cart.id, isOpen])
  useEffect(() => { setIsLoading(false) }, [selectedPaymentMethod, cart.id, isOpen])
  const setPaymentMethod = async (method: string) => {
    const current = requests.begin()
    setError(null)
    setSelectedPaymentMethod(method)
    if (isStripeLike(method)) {
      const started = await initiatePaymentSession(cart, {
        provider_id: method,
      }).catch(() => null)
      if (!current()) return
      if (!started || !started.ok) {
        setError(started ? started.message : "We could not start that payment method. Please try again.")
      }
    } else {
      // The price depends on the method (crypto discount, Cash App fee): settle it on the server now, before any
      // session exists, so the summary shows the final total and a quote or instructions are built from it.
      const priced = await setPaymentMethodPricing(cart.id, method).catch(() => null)
      if (!current()) return
      if (priced?.ok) {
        refreshRoute()
      } else {
        setError(priced ? priced.message : "We could not set the payment method. Please try again.")
      }
    }
  }

  // Titles carry the rule when it is on ("Crypto (5% off)"); the server prices, this only labels.
  const infoMap = {
    ...paymentInfoMap,
    ...(pricingRules?.crypto_discount_percent && paymentInfoMap.pp_crypto_default
      ? {
          pp_crypto_default: {
            ...paymentInfoMap.pp_crypto_default,
            title: `${paymentInfoMap.pp_crypto_default.title} (${pricingRules.crypto_discount_percent}% off)`,
          },
        }
      : {}),
    ...(pricingRules?.cashapp_fee_percent && paymentInfoMap.pp_cashapp_default
      ? {
          pp_cashapp_default: {
            ...paymentInfoMap.pp_cashapp_default,
            title: `${paymentInfoMap.pp_cashapp_default.title} (+${pricingRules.cashapp_fee_percent}% fee)`,
          },
        }
      : {}),
  }

  const paidByGiftcard = !!(
    (cart as unknown as Record<string, unknown>)?.gift_cards && ((cart as unknown as Record<string, unknown>)?.gift_cards as unknown[])?.length > 0 && cart?.total === 0
  )

  const octoPayReady = isOctoPayProvider(chosenOctoPay)

  const paymentReady =
    ((activeSession || octoPayReady) &&
      (cart?.shipping_methods?.length ?? 0) !== 0 &&
      ageVerified) ||
    paidByGiftcard

  const createQueryString = useCallback(
    (name: string, value: string) => {
      const params = new URLSearchParams(searchParams)
      params.set(name, value)

      return params.toString()
    },
    [searchParams]
  )

  const handleEdit = () => {
    router.push(pathname + "?" + createQueryString("step", "payment"), {
      scroll: false,
    })
  }

  const handleSubmit = async () => {
    const current = requests.begin()
    setIsLoading(true)
    try {
      const shouldInputPaymentDetails =
        isStripeLike(selectedPaymentMethod) && !activeSession

      const checkActiveSession =
        activeSession?.provider_id === selectedPaymentMethod

      const octopay = isOctoPayProvider(selectedPaymentMethod)

      if (!checkActiveSession && !octopay) {
        const started = await initiatePaymentSession(cart, {
          provider_id: selectedPaymentMethod,
        })
        if (!current()) return
        if (!started.ok) {
          setError(started.message)
          return
        }
      }

      if (!shouldInputPaymentDetails) {
        const params = new URLSearchParams(createQueryString("step", "review"))

        if (octopay) {
          params.set("pm", selectedPaymentMethod)
        } else {
          params.delete("pm")
        }

        return router.push(pathname + "?" + params.toString(), {
          scroll: false,
        })
      }
    } catch {
      if (!current()) return
      setError("We could not start your payment. Please try again.")
    } finally {
      if (current()) setIsLoading(false)
    }
  }

  useEffect(() => {
    setError(null)
  }, [isOpen])

  const summaryProviderId = octoPayReady
    ? (chosenOctoPay ?? "")
    : (activeSession?.provider_id ?? selectedPaymentMethod)

  return (
    <div className="rf-checkout-step" data-open={isOpen}>
      <div className="flex flex-row items-center justify-between mb-6">
        <Heading
          level="h2"
          className={clx(
            "rf-step-title rf-checkout-task-title",
            {
              "text-fg-muted pointer-events-none select-none":
                !isOpen && !paymentReady,
            }
          )}
        >
          <CheckoutStepNumber number={stepNumber} />
          Payment
          {!isOpen && paymentReady && <CheckCircleSolid />}
        </Heading>
        {!isOpen && paymentReady && (
          <Text>
            <button
              onClick={handleEdit}
              className="rf-checkout-edit text-action-text hover:underline"
              data-testid="edit-payment-button"
            >
              Edit
            </button>
          </Text>
        )}
      </div>
      <div>
        <div className={isOpen ? "block" : "hidden"}>
          {!paidByGiftcard && paymentMethods.length === 0 && (
            <Text
              className="txt-medium text-ui-fg-subtle"
              data-testid="no-payment-methods"
            >
              No payment methods are available right now. Please try again
              shortly.
            </Text>
          )}

          {!paidByGiftcard && paymentMethods.length > 0 && (
            <>
              <RadioGroup
                value={selectedPaymentMethod}
                onChange={(value: string) => setPaymentMethod(value)}
              >
                {paymentMethods.map((paymentMethod) => (
                  <div key={paymentMethod.id}>
                    {isStripeLike(paymentMethod.id) ? (
                      <StripePaymentContainer
                        paymentProviderId={paymentMethod.id}
                        selectedPaymentOptionId={selectedPaymentMethod}
                        paymentInfoMap={infoMap}
                        setError={setError}
                        setPaymentComplete={setPaymentComplete}
                      />
                    ) : (
                      <PaymentContainer
                        paymentInfoMap={infoMap}
                        paymentProviderId={paymentMethod.id}
                        selectedPaymentOptionId={selectedPaymentMethod}
                      >
                        {selectedPaymentMethod === paymentMethod.id &&
                          paymentHint(paymentMethod.id, pricingRules)}
                      </PaymentContainer>
                    )}
                  </div>
                ))}
              </RadioGroup>
            </>
          )}

          {paidByGiftcard && (
            <div className="flex min-w-0 flex-col">
              <Text className="txt-medium-plus text-ui-fg-base mb-1">
                Payment method
              </Text>
              <Text
                className="txt-medium text-ui-fg-subtle"
                data-testid="payment-method-summary"
              >
                Gift card
              </Text>
            </div>
          )}

          <ErrorMessage
            error={error}
            data-testid="payment-method-error-message"
          />

          <Button
            size="large"
            className="mt-6"
            onClick={handleSubmit}
            isLoading={isLoading}
            disabled={
              (isStripeLike(selectedPaymentMethod) && !paymentComplete) ||
              (!selectedPaymentMethod && !paidByGiftcard) ||
              !ageVerified
            }
            data-testid="submit-payment-button"
          >
            {!activeSession && isStripeLike(selectedPaymentMethod)
              ? "Enter payment details"
              : "Continue to review"}
          </Button>
        </div>

        <div className={isOpen ? "hidden" : "block"}>
          {cart && paymentReady && (activeSession || octoPayReady) ? (
            <div className="flex items-start gap-x-1 w-full">
              <div className="flex min-w-0 flex-col">
                <Text className="txt-medium-plus text-ui-fg-base mb-1">
                  Payment method
                </Text>
                <Text
                  className="txt-medium text-ui-fg-subtle"
                  data-testid="payment-method-summary"
                >
                  {paymentInfoMap[summaryProviderId]?.title || summaryProviderId}
                </Text>
              </div>
              {hasFollowUpPaymentStep(summaryProviderId) && (
              <div className="flex min-w-0 flex-col">
                <Text className="txt-medium-plus text-ui-fg-base mb-1">
                  Payment details
                </Text>
                <div
                  className="flex gap-2 txt-medium text-ui-fg-subtle items-center"
                  data-testid="payment-details-summary"
                >
                  <Container className="flex items-center min-h-7 w-fit p-2">
                    {paymentInfoMap[summaryProviderId]?.icon || (
                      <CreditCard />
                    )}
                  </Container>
                  <Text>Another step will appear</Text>
                </div>
              </div>
              )}
            </div>
          ) : paidByGiftcard ? (
            <div className="flex min-w-0 flex-col">
              <Text className="txt-medium-plus text-ui-fg-base mb-1">
                Payment method
              </Text>
              <Text
                className="txt-medium text-ui-fg-subtle"
                data-testid="payment-method-summary"
              >
                Gift card
              </Text>
            </div>
          ) : null}
        </div>
      </div>
      <Divider className="rf-step-divider" />
    </div>
  )
}

export default Payment
