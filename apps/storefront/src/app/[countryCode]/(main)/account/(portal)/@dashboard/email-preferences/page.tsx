import { Metadata } from "next"
import { retrieveCustomer } from "@lib/data/customer"
import ActionButton from "@modules/design/components/action-button"

import { retrieveEmailPreferences } from "@lib/data/email-preferences"
import EmailPreferencesForm from "@modules/account/components/email-preferences"

export const metadata: Metadata = {
  title: "Email preferences",
  description: "Choose which Rapid Fire emails you receive.",
}

export default async function EmailPreferencesPage() {
  if (!await retrieveCustomer()) return null
  const preferences = await retrieveEmailPreferences()
  if (!preferences) {
    return (
      <div className="rf-account-notice" role="alert">
        <h1>Email preferences didn’t load</h1>
        <ActionButton href="/account">Back to account</ActionButton>
      </div>
    )
  }
  return (
    <div className="w-full" data-testid="email-preferences-page">
      <div className="mb-8 flex flex-col gap-y-4">
        <h1 className="text-2xl-semi">Email preferences</h1>
        <p className="text-base-regular">Choose which emails Rapid Fire sends you. You can change this at any time.</p>
      </div>
      <EmailPreferencesForm initial={preferences} />
    </div>
  )
}
