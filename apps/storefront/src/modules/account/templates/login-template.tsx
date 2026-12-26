"use client"

import { usePathname, useSearchParams } from "next/navigation"
import { useState } from "react"

import { safeReturnTo, type SocialProvider, type SocialProviderFlags } from "@lib/social/shared"
import ClaimAccount from "@modules/account/components/claim-account"
import Register from "@modules/account/components/register"
import Login from "@modules/account/components/login"

export enum LOGIN_VIEW {
  SIGN_IN = "sign-in",
  REGISTER = "register",
  CLAIM = "claim",
}

export type SocialLoginProps = {
  countryCode: string
  providers: SocialProviderFlags
  /** A Google / Apple identity waiting for the shopper to prove the existing account with its password. */
  pendingLink: { provider: SocialProvider; email: string } | null
  socialError: string | null
  returnTo: string
}

const LoginTemplate = (social: SocialLoginProps) => {
  // /account?view=claim opens the "Claim your account" form directly.
  const searchParams = useSearchParams()
  const pathname = usePathname()
  const returnTo = safeReturnTo(pathname !== `/${social.countryCode}/account` ? pathname : social.returnTo, social.countryCode)
  const entry = { ...social, returnTo }
  const [currentView, setCurrentView] = useState<LOGIN_VIEW>(
    searchParams.get("view") === LOGIN_VIEW.CLAIM
      ? LOGIN_VIEW.CLAIM
      : LOGIN_VIEW.SIGN_IN
  )

  return (
    <div className="original-auth-wrap flex w-full justify-center">
      {currentView === LOGIN_VIEW.SIGN_IN && (
        <Login setCurrentView={setCurrentView} social={entry} from={returnTo === pathname ? undefined : returnTo} />
      )}
      {currentView === LOGIN_VIEW.REGISTER && (
        <Register setCurrentView={setCurrentView} social={entry} />
      )}
      {currentView === LOGIN_VIEW.CLAIM && (
        <ClaimAccount setCurrentView={setCurrentView} />
      )}
    </div>
  )
}

export default LoginTemplate
