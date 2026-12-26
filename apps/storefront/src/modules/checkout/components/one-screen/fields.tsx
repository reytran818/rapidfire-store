"use client"

import { US_STATES } from "@lib/util/address"
import type { FieldErrors } from "@lib/util/checkout-fields"
import type { AddressValues, Country } from "@lib/util/checkout-view"
import ChevronDown from "@modules/common/icons/chevron-down"
import { clsx as clx } from "clsx"
import React, { useState } from "react"

/** What is wrong with a field, right under it. */
export const FieldError = ({ name, errors }: { name: string; errors: FieldErrors }) =>
  errors[name] ? (
    <p id={`${name}-error`} className="mt-1 text-note text-danger" data-testid="field-error">
      {errors[name]}
    </p>
  ) : null

/** Ties a field to its message, so a screen reader reads both when the field gets the focus. */
export const invalid = (name: string, errors: FieldErrors) =>
  errors[name] ? { "aria-invalid": true, "aria-describedby": `${name}-error` } : {}

// Room for the label above what was typed, without one touching the other. The height comes from the padding: a rule for touch
// screens in globals.css sets the least height of an input, and would leave it lower than the select beside it. The space at the
// sides does not grow with the text, which needs the room itself on a small screen.
const frame = "block w-full min-h-11 min-w-0 appearance-none rounded-btn border border-hairline-strong bg-panel-sunken pb-1.5 pt-6 leading-5 text-fg aria-[invalid]:border-danger"
const caption = "pointer-events-none absolute left-0 top-4 mx-[12px] max-w-[calc(100%-24px)] origin-0 truncate px-[4px] text-fg-muted"
/** The caption gets smaller where it does not fit (`rf-field` in bag-checkout.css). */
const lengthOf = (label: string) => ({ "--length": label.length }) as React.CSSProperties

type FieldProps = { name: string; label: string; errors: FieldErrors; className?: string }

export const Field = ({ name, label, errors, className, ...props }: FieldProps & React.InputHTMLAttributes<HTMLInputElement>) => (
  <div className={clx("min-w-0", className)}>
    <div className="rf-field relative flex w-full txt-compact-medium" style={lengthOf(label)}>
      <input id={name} name={name} placeholder=" " enterKeyHint="next" className={clx(frame, "px-[16px]")} {...invalid(name, errors)} {...props} />
      <label htmlFor={name} className={caption}>
        {label}
      </label>
    </div>
    <FieldError name={name} errors={errors} />
  </div>
)

export const SelectField = ({ name, label, errors, className, children, ...props }: FieldProps & React.SelectHTMLAttributes<HTMLSelectElement>) => (
  <div className={clx("min-w-0", className)}>
    <div className="rf-field relative flex w-full txt-compact-medium" style={lengthOf(label)}>
      <select id={name} name={name} className={clx(frame, "pl-[16px] pr-[36px]")} {...invalid(name, errors)} {...props}>
        {children}
      </select>
      <label htmlFor={name} className={clx(caption, "-translate-y-2 text-xsmall-regular")}>
        {label}
      </label>
      <ChevronDown className="pointer-events-none absolute inset-y-0 right-[12px] my-auto text-fg-muted" />
    </div>
    <FieldError name={name} errors={errors} />
  </div>
)

// The rows of an address. Fields of one row stand side by side while they fit, at any text size, and never next to those of another.
const ROW = "flex min-w-0 flex-wrap gap-3"
const HALF = "flex-[1_1_8.5rem]"
const LONG = "flex-[1_1_12rem]"

/**
 * An address, uncontrolled: what a shopper typed belongs to the page, and nothing that arrives from the server later writes
 * over it. `use` is what a browser fills it with: "shipping" or "billing".
 */
export function AddressFields({ prefix, use, values, countries, errors }: {
  prefix: "shipping_address" | "billing_address"
  use: "shipping" | "billing"
  values: AddressValues
  countries: Country[]
  errors: FieldErrors
}) {
  const [country, setCountry] = useState(values.country_code)
  // Empty until one is chosen, which in this store means the US.
  const us = (country || "us") === "us"
  const field = (part: string, autoComplete: string, testId: string) => ({
    name: `${prefix}.${part}`,
    defaultValue: values[part],
    autoComplete: `${use} ${autoComplete}`,
    // Not every country has states.
    required: !["address_2", "company", us ? "" : "province"].includes(part),
    errors,
    "data-testid": testId,
  })
  const state = {
    ...field("province", "address-level1", `${use}-province-input`),
    // A state of one country is no answer for another.
    ...(country === values.country_code ? {} : { defaultValue: "" }),
  }
  return (
    <div className="grid min-w-0 gap-3">
      <div className={ROW}>
        <Field label="First name" className={HALF} {...field("first_name", "given-name", `${use}-first-name-input`)} />
        <Field label="Last name" className={HALF} {...field("last_name", "family-name", `${use}-last-name-input`)} />
      </div>
      <Field label="Address" {...field("address_1", "address-line1", `${use}-address-input`)} />
      <div className={ROW}>
        <Field label="Apt, suite (optional)" className={LONG} {...field("address_2", "address-line2", `${use}-address-2-input`)} />
        <Field label="Company (optional)" className={LONG} {...field("company", "organization", `${use}-company-input`)} />
      </div>
      <div className={ROW}>
        <Field label="City" className="flex-[3_1_12rem]" {...field("city", "address-level2", `${use}-city-input`)} />
        {/* State and ZIP code are read together, so a narrow screen moves them to the next row together. */}
        <div className={clx(ROW, "flex-[4_1_15rem]")}>
          {us ? (
            <SelectField label="State" className="flex-[3_1_8rem]" {...state}>
              <option value="">Choose</option>
              {US_STATES.map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </SelectField>
          ) : (
            <Field label="State / Province" className="flex-[3_1_8rem]" {...state} />
          )}
          <Field
            label={us ? "ZIP code" : "Postal code"}
            className="flex-[2_1_6rem]"
            inputMode={us ? "numeric" : undefined}
            {...field("postal_code", "postal-code", use === "shipping" ? "shipping-postal-code-input" : "billing-postal-input")}
          />
        </div>
      </div>
      <SelectField
        label="Country"
        {...field("country_code", "country", `${use}-country-select`)}
        onChange={(event) => setCountry(event.target.value)}
      >
        {countries.length === 1 ? null : <option value="">Choose</option>}
        {countries.map(({ code, name }) => (
          <option key={code} value={code}>
            {name}
          </option>
        ))}
      </SelectField>
    </div>
  )
}
