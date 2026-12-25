import { US_STATES, usStateCode } from "@lib/util/address"
import Input from "@modules/common/components/input"
import NativeSelect from "@modules/common/components/native-select"
import React from "react"

type StateFieldProps = {
  /** The address's country; empty until one is chosen, which in this store means the US. */
  country: string
  name: string
  value: string
  onChange: React.ChangeEventHandler<HTMLInputElement | HTMLSelectElement>
  "data-testid"?: string
}

/**
 * A US address picks its state from a list, so every order carries one a parcel label can use. A saved value that is no
 * state shows as not chosen (a select would otherwise fall back to its first option). Any other country types it.
 */
const StateField = ({ country, value, ...props }: StateFieldProps) =>
  (country || "us") === "us" ? (
    <NativeSelect placeholder="State" autoComplete="address-level1" value={usStateCode(value) ?? ""} required {...props}>
      {US_STATES.map(([code, name]) => (
        <option key={code} value={code}>
          {name}
        </option>
      ))}
    </NativeSelect>
  ) : (
    <Input label="State / Province" autoComplete="address-level1" value={value} {...props} />
  )

export default StateField
