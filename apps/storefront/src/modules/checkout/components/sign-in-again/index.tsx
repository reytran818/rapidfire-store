"use client"

import { signInAgain } from "@lib/data/customer"
import { actionButtonClasses } from "@modules/design/components/action-button-classes"
import { unstable_rethrow, usePathname } from "next/navigation"
import { useState } from "react"

/** The way to the sign-in for a customer whose sign-in ran out. It leads back to this page afterwards. */
export default function SignInAgain() {
  const pathname = usePathname()
  const [failed, setFailed] = useState(false)
  const signIn = () => {
    setFailed(false)
    signInAgain(pathname).catch((error) => {
      // The way to that page comes as an error, which is for Next.
      unstable_rethrow(error)
      setFailed(true)
    })
  }
  return (
    <>
      <button type="button" className={actionButtonClasses({ variant: "outline" })} onClick={signIn} data-testid="checkout-sign-in">
        Sign in
      </button>
      {failed && <p className="text-body text-danger">We could not open the sign-in page. Check your connection and try again.</p>}
    </>
  )
}
