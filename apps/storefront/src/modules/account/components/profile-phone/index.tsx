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

const ProfileEmail: React.FC<MyInformationProps> = ({ customer }) => {
  const [successState, setSuccessState] = React.useState(false)

  const updateCustomerPhone = async (
    _currentState: Record<string, unknown>,
    formData: FormData
  ) => {
    const customer = {
      phone: formData.get("phone") as string,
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

  const [state, formAction] = useCurrentActionState(updateCustomerPhone, {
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
    <form action={formAction} ref={keepEntries} className="w-full">
      <AccountInfo
        label="Phone"
        currentInfo={customer.phone || "Not added"}
        isSuccess={successState}
        isError={!!state.error}
        errorMessage={state.error || undefined}
        clearState={clearState}
        data-testid="account-phone-editor"
      >
        <div className="grid grid-cols-1 gap-y-2">
          <Input
            label="Phone"
            name="phone"
            type="phone"
            autoComplete="tel"
            required
            defaultValue={customer.phone ?? ""}
            data-testid="phone-input"
          />
        </div>
      </AccountInfo>
    </form>
  )
}

export default ProfileEmail
