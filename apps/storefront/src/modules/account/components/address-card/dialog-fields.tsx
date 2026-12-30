"use client"

import { addressDialogErrors, firstAddressError, type AddressDialogErrors } from "@lib/util/address-dialog"
import { US_STATES, usStateCode } from "@lib/util/address"
import { Field, SelectField } from "@modules/checkout/components/one-screen/fields"
import { HttpTypes } from "@medusajs/types"
import React, { useState } from "react"

type Saved = Partial<Record<"first_name" | "last_name" | "company" | "address_1" | "address_2" | "city" | "province" | "postal_code" | "country_code" | "phone", string | null>>

/**
 * Save checks the required fields first: an empty one gets its message right under it and the first of them gets the
 * focus. Nothing is sent until they are all there, and a message goes away as soon as its field is typed in.
 */
export function useAddressGuard() {
  const [errors, setErrors] = useState<AddressDialogErrors>({})
  const onSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    const form = event.currentTarget
    const found = addressDialogErrors((name) => {
      const el = form.elements.namedItem(name)
      return el && "value" in el ? String((el as unknown as HTMLInputElement).value) : ""
    })
    setErrors(found)
    const first = firstAddressError(found)
    if (!first) return
    event.preventDefault()
    ;(form.elements.namedItem(first) as HTMLElement | null)?.focus()
  }
  const onChange = (event: React.FormEvent<HTMLFormElement>) => {
    const name = (event.target as HTMLInputElement).name
    if (name) setErrors((current) => (current[name] ? Object.fromEntries(Object.entries(current).filter(([key]) => key !== name)) : current))
  }
  return { errors, onSubmit, onChange, reset: () => setErrors({}) }
}

/** The fields of the add and edit dialogs: the State list and the labels of the checkout, with a message under each empty field. */
export default function AddressDialogFields({ region, address, errors }: { region: HttpTypes.StoreRegion; address?: Saved; errors: AddressDialogErrors }) {
  const countries = (region.countries ?? []).map((country) => ({ code: String(country.iso_2), name: String(country.display_name) }))
  const saved = address?.country_code ?? (countries.length === 1 ? countries[0].code : "")
  const [country, setCountry] = useState(saved)
  const us = (country || "us") === "us"
  // A saved state that is on no list ("Armed Forces", a typing error) stays chosen as it is: changing a phone number must not lose it.
  const state = usStateCode(address?.province)
  const unlisted = !state && saved === country ? address?.province?.trim() || null : null
  return (
    <div className="grid w-full gap-3">
      <div className="grid gap-3 xsmall:grid-cols-2">
        <Field name="first_name" label="First name" errors={errors} required autoComplete="given-name" defaultValue={address?.first_name ?? undefined} data-testid="first-name-input" />
        <Field name="last_name" label="Last name" errors={errors} required autoComplete="family-name" defaultValue={address?.last_name ?? undefined} data-testid="last-name-input" />
      </div>
      <Field name="company" label="Company (optional)" errors={errors} autoComplete="organization" defaultValue={address?.company ?? undefined} data-testid="company-input" />
      <Field name="address_1" label="Address" errors={errors} required autoComplete="address-line1" defaultValue={address?.address_1 ?? undefined} data-testid="address-1-input" />
      <Field name="address_2" label="Apt, suite (optional)" errors={errors} autoComplete="address-line2" defaultValue={address?.address_2 ?? undefined} data-testid="address-2-input" />
      <Field name="city" label="City" errors={errors} required autoComplete="address-level2" defaultValue={address?.city ?? undefined} data-testid="city-input" />
      <div className="grid gap-3 xsmall:grid-cols-2">
        {us ? (
          <SelectField name="province" label="State" errors={errors} required autoComplete="address-level1" defaultValue={state ?? unlisted ?? ""} data-testid="state-input">
            <option value="">Choose</option>
            {unlisted ? <option value={unlisted}>{unlisted}</option> : null}
            {US_STATES.map(([code, name]) => (
              <option key={code} value={code}>{name}</option>
            ))}
          </SelectField>
        ) : (
          <Field name="province" label="State / Province" errors={errors} autoComplete="address-level1" defaultValue={saved === country ? address?.province ?? undefined : undefined} data-testid="state-input" />
        )}
        <Field name="postal_code" label={us ? "ZIP code" : "Postal code"} errors={errors} required inputMode={us ? "numeric" : undefined} autoComplete="postal-code" defaultValue={address?.postal_code ?? undefined} data-testid="postal-code-input" />
      </div>
      <SelectField name="country_code" label="Country" errors={errors} required autoComplete="country" defaultValue={saved} onChange={(event) => setCountry(event.target.value)} data-testid="country-select">
        {countries.length === 1 ? null : <option value="">Choose</option>}
        {countries.map(({ code, name }) => (
          <option key={code} value={code}>{name}</option>
        ))}
      </SelectField>
      <Field name="phone" label="Phone (optional)" errors={errors} type="tel" autoComplete="tel" defaultValue={address?.phone ?? undefined} data-testid="phone-input" />
    </div>
  )
}
