"use client"

import type { FieldErrors } from "@lib/util/checkout-fields"
import React from "react"
import { FieldError, invalid } from "./fields"

type Option = {
  id: string
  title: string
  /** Right of the title: a price or the mark of a payment method. */
  side?: React.ReactNode
  note?: React.ReactNode
  disabled?: boolean
}

/** One of several ways, as native radio buttons: they work before the page's script is there and keep the arrow keys. */
export const Choices = ({ name, labelledBy, options, chosen, onChoose, errors, testId }: {
  name: string
  labelledBy: string
  options: Option[]
  chosen: string | undefined
  onChoose: (id: string) => void
  errors: FieldErrors
  testId: string
}) => (
  <div
    role="radiogroup"
    aria-labelledby={labelledBy}
    className="grid grid-cols-[minmax(0,1fr)] gap-2"
    data-testid={`${testId}s-container`}
    {...invalid(name, errors)}
  >
    {options.map(({ id, title, side, note, disabled }) => (
      <label
        key={id}
        className="rf-checkout-choice flex min-h-11 cursor-pointer items-start gap-[12px] rounded-btn border px-[16px] py-3 text-body [overflow-wrap:anywhere] has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50"
        data-testid={`${testId}-radio`}
      >
        <input
          type="radio"
          name={name}
          value={id}
          checked={id === chosen}
          disabled={disabled}
          onChange={() => onChoose(id)}
          // Read out with the choice as well: not every screen reader says what belongs to the group.
          aria-describedby={errors[name] ? `${name}-error` : undefined}
          className="mt-0.5 min-h-5 w-5 shrink-0 accent-action"
        />
        <span className="grid min-w-0 flex-1 gap-1">
          <span className="flex flex-wrap items-center justify-between gap-x-[12px] font-medium text-fg">
            {title}
            {side ? <span className="tabular-nums">{side}</span> : null}
          </span>
          {note ? <span className="text-note text-fg-muted">{note}</span> : null}
        </span>
      </label>
    ))}
    <FieldError name={name} errors={errors} />
  </div>
)
