import { Metadata } from "next"

import ProfilePhone from "@modules/account//components/profile-phone"
import ProfileBillingAddress from "@modules/account/components/profile-billing-address"
import ProfileEmail from "@modules/account/components/profile-email"
import ProfileName from "@modules/account/components/profile-name"
import { notFound } from "next/navigation"
import { listRegions } from "@lib/data/regions"
import { retrieveCustomer } from "@lib/data/customer"
import { getEnabledSocialProviders, getSignInMethods } from "@lib/data/social-auth"
import { SOCIAL_LABELS, isSocialProvider, socialErrorMessage } from "@lib/social/shared"
import SignInMethods from "@modules/account/components/sign-in-methods"
import SocialNotice from "@modules/account/components/social-buttons/notice"

export const metadata: Metadata = {
  title: "Profile",
  description: "View and edit your Rapid Fire profile.",
  robots: { index: false, follow: false },
}

type Props = {
  params: Promise<{ countryCode: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)

export default async function Profile({ params, searchParams }: Props) {
  const { countryCode } = await params
  const query = await searchParams
  const [customer, regions, methods, providers] = await Promise.all([
    retrieveCustomer(),
    listRegions(),
    getSignInMethods(),
    getEnabledSocialProviders(),
  ])
  const linkedNow = first(query.social_linked)
  const socialError = socialErrorMessage(first(query.social_error))
  // Hidden entirely while no provider is on and none is linked, so a store without credentials looks unchanged.
  const showMethods = Boolean(methods && (providers.google || providers.apple || methods.providers.length))

  if (!customer) return null

  if (!regions) {
    notFound()
  }

  return (
    <div className="w-full" data-testid="profile-page-wrapper">
      <div className="mb-8 flex flex-col gap-y-4">
        <h1 className="text-2xl-semi">Profile</h1>
        <p className="text-base-regular">
          View and update your profile information, including your name, email,
          and phone number. You can also update your billing address.
        </p>
      </div>
      {socialError && (
        <SocialNotice tone="error" data-testid="social-error">
          {socialError}
        </SocialNotice>
      )}
      {isSocialProvider(linkedNow) && (
        <SocialNotice tone="info" data-testid="social-linked">
          {SOCIAL_LABELS[linkedNow]} is now connected to your account.
        </SocialNotice>
      )}
      <div className="flex flex-col gap-y-8 w-full">
        <ProfileName customer={customer} />
        <Divider />
        <ProfileEmail customer={customer} />
        <Divider />
        <ProfilePhone customer={customer} />
        <Divider />
        {showMethods && methods && (
          <>
            <SignInMethods methods={methods} providers={providers} countryCode={countryCode} />
            <Divider />
          </>
        )}
        {/* <ProfilePassword customer={customer} />
        <Divider /> */}
        <ProfileBillingAddress customer={customer} regions={regions} />
      </div>
    </div>
  )
}

const Divider = () => {
  return <div className="w-full h-px bg-hairline" />
}
