"use client"

import { track } from "@lib/tracking/track"
import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { CheckDraw } from "@modules/design"
import { Badge, Input, Text } from "@modules/common/components/ui"
import React from "react"

import { applyPromotions } from "@lib/bag/actions"
import { keepEntries } from "@lib/util/keep-entries"
import { convertToLocale } from "@lib/util/money"
import { HttpTypes } from "@medusajs/types"
import Trash from "@modules/common/icons/trash"
import ErrorMessage from "../error-message"
import { SubmitButton } from "../submit-button"

type DiscountCodeProps = {
  cart: Pick<HttpTypes.StoreCart, "id" | "promotions" | "currency_code">
  /** Show the code field without the "Have a code?" toggle (the bag has its own button). */
  alwaysOpen?: boolean
  /** Only list applied promotions. */
  hideForm?: boolean
}

type CartPromotion = NonNullable<HttpTypes.StoreCart["promotions"]>[number]

const describePromotion = (
  promotion: CartPromotion,
  currencyCode: string
): string | null => {
  const method = promotion.application_method

  if (!method || method.value === undefined || method.value === null) {
    return null
  }

  if (method.type === "percentage") {
    return `${method.value}% off`
  }

  return `${convertToLocale({
    amount: +method.value,
    currency_code: method.currency_code ?? currencyCode,
  })} off`
}

/**
 * Promo codes go straight to Medusa promotions: POST /store/carts/:id with
 * promo_codes. The cart returns the applied promotions and the discount in its
 * totals, so nothing is calculated here.
 */
const DiscountCode: React.FC<DiscountCodeProps> = ({
  cart,
  alwaysOpen,
  hideForm,
}) => {
  const [isOpen, setIsOpen] = React.useState(false)
  const open = alwaysOpen || isOpen
  const [errorMessage, setErrorMessage] = React.useState("")
  const formRef = React.useRef<HTMLFormElement>(null)
  // A refused code stays in the field, so a typing error can be corrected.
  const setForm = React.useCallback((node: HTMLFormElement | null) => {
    formRef.current = node
    keepEntries(node)
  }, [])

  const { promotions = [] } = cart
  const appliedCodes = promotions
    .filter((p) => p.code !== undefined)
    .map((p) => p.code!)

  const requests = useRequestGeneration([cart.id])
  const removePromotionCode = async (code: string) => {
    const current = requests.begin()
    setErrorMessage("")

    const result = await applyPromotions(appliedCodes.filter((c) => c !== code)).catch(() => null)
    if (!current()) return
    if (!result || !result.ok) setErrorMessage(result ? result.message : "We could not remove that code. Please try again.")
  }

  const addPromotionCode = async (formData: FormData) => {
    const current = requests.begin()
    setErrorMessage("")

    const code = formData.get("code")?.toString().trim()

    if (!code) {
      return
    }

    const result = await applyPromotions([...appliedCodes, code]).catch(() => null)
    if (!current()) return
    const works = !!result?.ok && result.data.some((one) => one.toLowerCase() === code.toLowerCase())
    // Whether a code worked, never the code itself.
    track({ type: "promo_code", ok: works })
    const field = formRef.current?.querySelector("input")
    if (works && field) field.value = ""
    if (!works) setErrorMessage(!result ? "We could not apply that code. Please try again." : result.ok ? "That code doesn’t apply to this cart. Check the offer details." : result.message)
  }

  return (
    <div className="rf-checkout-code w-full flex flex-col">
      <div className="txt-medium">
        {!hideForm && (
        <form
          ref={setForm}
          action={addPromotionCode}
          className={alwaysOpen ? "w-full" : isOpen ? "w-full mb-5" : "w-full desktop:mb-5"}
        >
          {!alwaysOpen && (
            <button
              onClick={() => setIsOpen(!isOpen)}
              type="button"
              aria-expanded={isOpen}
              className="txt-medium font-semibold text-fg underline underline-offset-4 hover:text-ui-fg-interactive-hover my-2"
              data-testid="add-discount-button"
            >
              Have a code?
            </button>
          )}

          {open && (
            <div className="flex w-full gap-x-2 items-end">
              <label className="flex min-w-0 flex-1 flex-col gap-2 text-note font-medium text-fg">
                <span>Enter promo code</span>
                <Input
                  className="w-full"
                  id="promotion-input"
                  name="code"
                  type="text"
                  aria-label="Enter promo code"
                  autoComplete="off"
                  autoFocus={false}
                  data-testid="discount-input"
                />
              </label>
              <SubmitButton
                variant="secondary"
                data-testid="discount-apply-button"
              >
                Use code
              </SubmitButton>
            </div>
          )}
        </form>
        )}
        {/* Not with the field: a code can fail to go away while the field is closed. */}
        <ErrorMessage
          error={errorMessage}
          data-testid="discount-error-message"
        />

        {promotions.length > 0 && (
          <div className={alwaysOpen ? "mt-3 flex w-full items-center" : "w-full flex items-center"}>
            <div className="flex flex-col w-full">
              <span className="txt-medium text-ui-fg-base mb-2 flex items-center gap-1.5">
                <CheckDraw size={16} tick className="text-action-text" />
                Applied discounts
              </span>

              {promotions.map((promotion) => {
                const detail = describePromotion(promotion, cart.currency_code)

                return (
                  <div
                    key={promotion.id}
                    className="flex items-center justify-between w-full max-w-full mb-2"
                    data-testid="discount-row"
                  >
                    <Text
                      as="div"
                      className="flex gap-x-2 items-baseline txt-small-plus w-4/5 pr-1"
                    >
                      <Badge
                        color={promotion.is_automatic ? "green" : "grey"}
                        data-testid="discount-code"
                      >
                        {promotion.code}
                      </Badge>
                      {detail && (
                        <span className="text-ui-fg-subtle truncate">
                          {detail}
                        </span>
                      )}
                    </Text>
                    {!promotion.is_automatic && (
                      <button
                        type="button"
                        className="flex min-h-11 min-w-11 items-center justify-center text-ui-fg-subtle hover:text-ui-fg-base"
                        onClick={() => {
                          if (promotion.code) {
                            removePromotionCode(promotion.code)
                          }
                        }}
                        data-testid="remove-discount-button"
                      >
                        <Trash size={14} />
                        <span className="sr-only">
                          Remove promo code {promotion.code}
                        </span>
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export default DiscountCode
