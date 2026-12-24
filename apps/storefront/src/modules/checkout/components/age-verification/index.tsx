"use client"

import CheckoutStepNumber from "../checkout-step-number"
import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { CheckDraw } from "@modules/design"
import { verifyCartAge } from "@lib/bag/actions"
import { todayIsoDate } from "@lib/util/age"
import { CheckCircleSolid } from "@medusajs/icons"
import ErrorMessage from "@modules/checkout/components/error-message"
import Divider from "@modules/common/components/divider"
import { Button, Heading, Text, clx } from "@modules/common/components/ui"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { useEffect, useState } from "react"

type AgeVerificationProps = {
  stepNumber: number
  verified: boolean
  // The step that follows once the age is verified.
  nextStep?: string
}

/**
 * Required before payment: date of birth plus an "I am 21 or older"
 * attestation, sent to POST /store/carts/:id/age-verification. The payment
 * step stays locked until the backend answers with success. A failure shows
 * the server's message as is.
 */
const AgeVerification = ({
  stepNumber,
  verified,
  nextStep = "payment",
}: AgeVerificationProps) => {
  const searchParams = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()

  const step = searchParams.get("step")
  // A visitor who jumps straight to the payment step without verifying lands here.
  const isOpen = step === "age" || (step === "payment" && !verified)

  const [dateOfBirth, setDateOfBirth] = useState("")
  const [attested, setAttested] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(false)

  useEffect(() => {
    setError(null)
  }, [isOpen])

  const goTo = (target: string) => {
    const params = new URLSearchParams(searchParams)
    params.set("step", target)
    router.push(pathname + "?" + params.toString(), { scroll: false })
  }

  const requests = useRequestGeneration([isOpen])
  useEffect(() => { setIsLoading(false) }, [isOpen])
  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    const current = requests.begin()
    event.preventDefault()
    setError(null)

    if (!dateOfBirth) {
      setError("Enter your date of birth.")
      return
    }

    if (!attested) {
      setError("Confirm that you are 21 or older to continue.")
      return
    }

    setIsLoading(true)

    try {
      const result = await verifyCartAge({ dateOfBirth, attested })
      if (!current()) return

      if (!result.success) {
        setError(result.error)
        return
      }

      goTo(nextStep)
    } catch {
      if (!current()) return
      setError("We could not verify your age. Please try again.")
    } finally {
      if (current()) setIsLoading(false)
    }
  }

  return (
    <div className="rf-checkout-step" data-open={isOpen} data-testid="age-verification-step">
      <div className="flex flex-row items-center justify-between mb-6">
        <Heading
          level="h2"
          className={clx(
            "rf-step-title rf-checkout-task-title",
            {
              "text-fg-muted pointer-events-none select-none":
                !isOpen && !verified,
            }
          )}
        >
          <CheckoutStepNumber number={stepNumber} />
          Age verification
          {!isOpen && verified && <CheckCircleSolid />}
        </Heading>
        {!isOpen && verified && (
          <Text>
            <button
              onClick={() => goTo("age")}
              className="rf-checkout-edit text-action-text hover:underline"
              data-testid="edit-age-button"
            >
              Edit
            </button>
          </Text>
        )}
      </div>

      {isOpen ? (
        <form onSubmit={handleSubmit} noValidate>
          <Text className="txt-medium text-ui-fg-subtle mb-4">
            You must be 21 or older to buy from us. Enter your date of birth
            and confirm below; we check it before you can pay.
          </Text>
          <div className="flex flex-col gap-y-4 max-w-sm">
            <div className="flex flex-col gap-y-1">
              <label
                htmlFor="age-date-of-birth"
                className="txt-compact-medium-plus text-ui-fg-base"
              >
                Date of birth <span className="text-danger">*</span>
              </label>
              <input
                id="age-date-of-birth"
                name="date_of_birth"
                type="date"
                required
                max={todayIsoDate()}
                min="1900-01-01"
                autoComplete="bday"
                value={dateOfBirth}
                onChange={(event) => setDateOfBirth(event.target.value)}
                className="min-h-11 w-full px-4 bg-panel-sunken border rounded-btn border-hairline-strong text-fg focus:outline-none focus:shadow-borders-interactive-with-active"
                data-testid="age-dob-input"
              />
            </div>
            <label
              htmlFor="age-attested"
              className="flex min-h-11 items-center gap-x-3 txt-medium text-ui-fg-base cursor-pointer"
            >
              <input
                id="age-attested"
                name="attested"
                type="checkbox"
                checked={attested}
                onChange={(event) => setAttested(event.target.checked)}
                className="min-h-5 w-5 shrink-0 rounded-btn accent-ui-fg-interactive"
                data-testid="age-attest-checkbox"
              />
              I am 21 or older
            </label>
          </div>
          <ErrorMessage error={error} data-testid="age-error-message" />
          <Button
            type="submit"
            size="large"
            className="mt-6"
            isLoading={isLoading}
            data-testid="submit-age-button"
          >
            Verify age and continue
          </Button>
        </form>
      ) : (
        verified && (
          <Text
            className="txt-medium text-ui-fg-subtle"
            data-testid="age-verified-summary"
          >
            <CheckDraw size={16} tick className="mr-1.5 inline-block align-[-2px] text-action-text" />
            Age confirmed: 21 or older.
          </Text>
        )
      )}
      <Divider className="rf-step-divider" />
    </div>
  )
}

export default AgeVerification
