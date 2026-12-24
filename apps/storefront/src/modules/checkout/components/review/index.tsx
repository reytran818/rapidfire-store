"use client"

import CheckoutStepNumber from "../checkout-step-number"
import { isOctoPayProvider } from "@lib/constants"
import { Heading, Text, clx } from "@modules/common/components/ui"

import PaymentButton from "../payment-button"
import { useSearchParams } from "next/navigation"
import { HttpTypes } from "@medusajs/types"

const Review = ({
  stepNumber,
  cart,
  ageVerified,
}: {
  stepNumber: number
  cart: HttpTypes.StoreCart
  ageVerified: boolean
}) => {
  const searchParams = useSearchParams()

  const isOpen = searchParams.get("step") === "review"

  const paidByGiftcard = !!(
    (cart as unknown as Record<string, unknown>)?.gift_cards && ((cart as unknown as Record<string, unknown>)?.gift_cards as unknown[])?.length > 0 && cart?.total === 0
  )

  // OctoSwitch has no Medusa payment collection until its own checkout starts.
  const previousStepsCompleted =
    cart.shipping_address &&
    (cart.shipping_methods?.length ?? 0) > 0 &&
    ageVerified &&
    (cart.payment_collection ||
      paidByGiftcard ||
      isOctoPayProvider(searchParams.get("pm")))

  return (
    <div className="rf-checkout-step" data-open={isOpen}>
      <div className="flex flex-row items-center justify-between mb-6">
        <Heading
          level="h2"
          className={clx(
            "rf-step-title rf-checkout-task-title",
            {
              "text-fg-muted pointer-events-none select-none": !isOpen,
            }
          )}
        >
          <CheckoutStepNumber number={stepNumber} />
          Review
        </Heading>
      </div>
      {isOpen && previousStepsCompleted && (
        <>
          <div className="flex items-start gap-x-1 w-full mb-6">
            <div className="w-full">
              <Text className="txt-medium-plus text-ui-fg-base mb-1">
                By clicking the Place Order button, you confirm that you have
                read, understand and accept our Terms of Use, Terms of Sale and
                Returns Policy and acknowledge that you have read our Privacy
                Policy.
              </Text>
            </div>
          </div>
          <PaymentButton cart={cart} data-testid="submit-order-button" />
        </>
      )}
    </div>
  )
}

export default Review
