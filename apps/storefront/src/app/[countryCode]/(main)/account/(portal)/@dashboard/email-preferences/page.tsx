import { Metadata } from "next"
import { retrieveCustomer } from "@lib/data/customer"
import { notFound } from "next/navigation"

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
    notFound()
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
