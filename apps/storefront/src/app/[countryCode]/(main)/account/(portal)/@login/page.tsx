import { Metadata } from "next"
import { pageTitle } from "@lib/seo/metadata"

import { getEnabledSocialProviders, getPendingLinkNotice } from "@lib/data/social-auth"
import { safeReturnTo, socialErrorMessage } from "@lib/social/shared"
import LoginTemplate from "@modules/account/templates/login-template"

export const metadata: Metadata = {
  title: { absolute: pageTitle("Sign in") },
  description: "Sign in to your Rapid Fire account.",
  robots: { index: false, follow: false },
}

type Props = {
  params: Promise<{ countryCode: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)

export default async function Login({ params, searchParams }: Props) {
  const { countryCode } = await params
  const query = await searchParams
  const [providers, pendingLink] = await Promise.all([getEnabledSocialProviders(), getPendingLinkNotice()])

  return (
    <LoginTemplate
      countryCode={countryCode}
      providers={providers}
      pendingLink={query.social_link ? pendingLink : null}
      socialError={socialErrorMessage(first(query.social_error))}
      returnTo={safeReturnTo(first(query.returnTo), countryCode)}
    />
  )
}
