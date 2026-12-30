"use client"

import { useCurrentActionState } from "@lib/hooks/use-current-action-state"
import { keepEntries } from "@lib/util/keep-entries"

import React, { useEffect } from "react"

import Input from "@modules/common/components/input"

import AccountInfo from "../account-info"
import { HttpTypes } from "@medusajs/types"
import { updateCustomer } from "@lib/data/customer"

type MyInformationProps = {
  customer: HttpTypes.StoreCustomer
}

const ProfileName: React.FC<MyInformationProps> = ({ customer }) => {
  const [successState, setSuccessState] = React.useState(false)

  const updateCustomerName = async (
    _currentState: Record<string, unknown>,
    formData: FormData
  ) => {
    const customer = {
      first_name: formData.get("first_name") as string,
      last_name: formData.get("last_name") as string,
    }

    try {
      const result = await updateCustomer(customer)
      return result.ok
        ? { success: true, error: null }
        : { success: false, error: result.message }
    } catch {
      return { success: false, error: "We could not save your profile. Please try again." }
    }
  }

  const [state, formAction] = useCurrentActionState(updateCustomerName, {
    error: null as string | null,
    success: false,
  }, [customer.id])

  const clearState = () => {
    setSuccessState(false)
  }

  useEffect(() => {
    setSuccessState(state.success)
  }, [state])

  return (
    <form action={formAction} ref={keepEntries} className="w-full overflow-visible">
      <AccountInfo
        label="Name"
        currentInfo={[customer.first_name, customer.last_name].filter(Boolean).join(" ") || "Not added"}
        isSuccess={successState}
        isError={!!state?.error}
        errorMessage={state?.error ?? undefined}
        clearState={clearState}
        data-testid="account-name-editor"
      >
        <div className="grid gap-4 small:grid-cols-2">
          <Input
            label="First name"
            name="first_name"
            required
            defaultValue={customer.first_name ?? ""}
            data-testid="first-name-input"
          />
          <Input
            label="Last name"
            name="last_name"
            required
            defaultValue={customer.last_name ?? ""}
            data-testid="last-name-input"
          />
        </div>
      </AccountInfo>
    </form>
  )
}

export default ProfileName
