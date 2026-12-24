"use client"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { useEffect, useRef, useState } from "react"
import { useSearchParams } from "next/navigation"
import ActionButton from "@modules/design/components/action-button"
import { confirmEmailVerification } from "@lib/data/customer"

type VerificationState = "verifying" | "success" | "error"

const VerifyAccount = () => {
  const searchParams = useSearchParams()
  const token = searchParams.get("token")
  const [state, setState] = useState<VerificationState>("verifying")
  // Guard against the effect running twice in React Strict Mode, which would
  // consume the single-use token before the customer sees the result.
  const pending = useRef<{ token: string; promise: ReturnType<typeof confirmEmailVerification> } | null>(null)
  const requests = useRequestGeneration([token])

  useEffect(() => {
    const current = requests.begin()

    if (!token) {
      setState("error")
      return
    }

    if (pending.current?.token !== token) pending.current = { token, promise: confirmEmailVerification(token).catch(() => ({ success: false })) }
    pending.current.promise.then(({ success }) => {
      if (current()) setState(success ? "success" : "error")
    }).catch(() => { if (current()) setState("error") })
  }, [token, requests])

  return (
    <div
      className="original-auth-panel w-full flex flex-col text-center gap-y-4"
      data-testid="verify-account-page"
    >
      <h1 className="text-large-semi uppercase">Email verification</h1>

      {state === "verifying" && (
        <p className="text-base-regular text-ui-fg-base">
          Verifying your email...
        </p>
      )}

      {state === "success" && (
        <>
          <p className="text-base-regular text-ui-fg-base">
            Your email is verified. You can now sign in to your account.
          </p>
          <ActionButton href="/account">Go to sign in</ActionButton>
        </>
      )}

      {state === "error" && (
        <>
          <p role="alert" className="text-base-regular text-danger">
            We could not verify this email. Sign in to request a new verification link.
          </p>
          <ActionButton href="/account" variant="outline">Go to sign in</ActionButton>
        </>
      )}
    </div>
  )
}

export default VerifyAccount
