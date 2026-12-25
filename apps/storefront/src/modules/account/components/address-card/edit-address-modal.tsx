"use client"

import { useCurrentActionState } from "@lib/hooks/use-current-action-state"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { withClientFallback } from "@lib/util/client-action"
import { keepEntries } from "@lib/util/keep-entries"

import {
  deleteCustomerAddress,
  updateCustomerAddress,
} from "@lib/data/customer"
import useToggleState from "@lib/hooks/use-toggle-state"
import { PencilSquare as Edit, Trash } from "@medusajs/icons"
import { HttpTypes } from "@medusajs/types"
import CountrySelect from "@modules/checkout/components/country-select"
import { SubmitButton } from "@modules/checkout/components/submit-button"
import Input from "@modules/common/components/input"
import Modal from "@modules/common/components/modal"
import AddressModalTitle from "./address-modal-title"
import Panel from "@modules/design/components/panel"
import ActionButton from "@modules/design/components/action-button"
import { Button, Heading, Text, clx } from "@modules/common/components/ui"
import Spinner from "@modules/common/icons/spinner"
import React, { useEffect, useState } from "react"

type EditAddressProps = {
  region: HttpTypes.StoreRegion
  address: HttpTypes.StoreCustomerAddress
  isActive?: boolean
}

const EditAddress: React.FC<EditAddressProps> = ({
  region,
  address,
  isActive = false,
}) => {
  const [removing, setRemoving] = useState(false)
  const [removeError, setRemoveError] = useState<string | null>(null)
  const [successState, setSuccessState] = useState(false)
  const { state, open, close: closeModal } = useToggleState(false)

  const [formState, formAction] = useCurrentActionState(withClientFallback(updateCustomerAddress, { success: false, error: "We could not save that address. Please try again." }), {
    success: false,
    error: null,
  } as { success: boolean; error: string | null }, [address.id, state])

  const close = () => {
    setSuccessState(false)
    closeModal()
  }

  useEffect(() => {
    if (successState) {
      close()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [successState])

  useEffect(() => {
    if (formState.success) {
      setSuccessState(true)
    }
  }, [formState])

  const requests = useRequestGeneration([address.id])
  useEffect(() => { setRemoving(false) }, [address.id])
  const removeAddress = async () => {
    const current = requests.begin()
    setRemoving(true)
    setRemoveError(null)
    try {
      const result = await deleteCustomerAddress(address.id)
      if (!current()) return
      if (!result.ok) setRemoveError(result.message)
    } catch {
      if (!current()) return
      setRemoveError("We could not remove that address. Please try again.")
    } finally {
      if (current()) setRemoving(false)
    }
  }

  return (
    <>
      <Panel
        className={clx(
          "flex min-w-0 flex-col gap-4 p-4 small:p-6",
          {
            "border-hairline-strong": isActive,
          }
        )}
        data-testid="address-container"
      >
        <div className="flex flex-col">
          <Heading
            level="h2"
            className="text-left text-base-semi"
            data-testid="address-name"
          >
            {address.first_name} {address.last_name}
          </Heading>
          {address.company && (
            <Text
              className="txt-compact-small text-ui-fg-base"
              data-testid="address-company"
            >
              {address.company}
            </Text>
          )}
          <Text className="flex flex-col text-left text-base-regular mt-2">
            <span data-testid="address-address">
              {address.address_1}
              {address.address_2 && <span>, {address.address_2}</span>}
            </span>
            <span data-testid="address-postal-city">
              {address.postal_code}, {address.city}
            </span>
            <span data-testid="address-province-country">
              {address.province && `${address.province}, `}
              {address.country_code?.toUpperCase()}
            </span>
          </Text>
        </div>
        <div className="flex flex-wrap items-center gap-3 border-t border-hairline pt-4">
          <ActionButton variant="outline" onClick={open} data-testid="address-edit-button" leading={<Edit />}>
            Edit
          </ActionButton>
          <ActionButton
            variant="ghost"
            onClick={removeAddress}
            disabled={removing}
            data-testid="address-delete-button"
            leading={removing ? <Spinner /> : <Trash />}
          >
            Remove
          </ActionButton>
        </div>
        <div role="alert" className="text-danger text-small-regular">
          {removeError}
        </div>
      </Panel>

      <Modal isOpen={state} close={close} data-testid="edit-address-modal">
        <AddressModalTitle close={close}>Edit address</AddressModalTitle>
        <form action={formAction} ref={keepEntries} className="rf-address-dialog-form">
          <input type="hidden" name="addressId" value={address.id} />
          <Modal.Body>
            <div className="grid w-full gap-3">
              <div className="grid gap-3 xsmall:grid-cols-2">
                <Input
                  label="First name"
                  name="first_name"
                  required
                  autoComplete="given-name"
                  defaultValue={address.first_name || undefined}
                  data-testid="first-name-input"
                />
                <Input
                  label="Last name"
                  name="last_name"
                  required
                  autoComplete="family-name"
                  defaultValue={address.last_name || undefined}
                  data-testid="last-name-input"
                />
              </div>
              <Input
                label="Company"
                name="company"
                autoComplete="organization"
                defaultValue={address.company || undefined}
                data-testid="company-input"
              />
              <Input
                label="Address"
                name="address_1"
                required
                autoComplete="address-line1"
                defaultValue={address.address_1 || undefined}
                data-testid="address-1-input"
              />
              <Input
                label="Apartment, suite, etc."
                name="address_2"
                autoComplete="address-line2"
                defaultValue={address.address_2 || undefined}
                data-testid="address-2-input"
              />
              <div className="grid gap-3 xsmall:grid-cols-2">
                <Input
                  label="Postal code"
                  name="postal_code"
                  required
                  autoComplete="postal-code"
                  defaultValue={address.postal_code || undefined}
                  data-testid="postal-code-input"
                />
                <Input
                  label="City"
                  name="city"
                  required
                  autoComplete="address-level2"
                  defaultValue={address.city || undefined}
                  data-testid="city-input"
                />
              </div>
              <Input
                label="Province / State"
                name="province"
                autoComplete="address-level1"
                defaultValue={address.province || undefined}
                data-testid="state-input"
              />
              <CountrySelect
                name="country_code"
                region={region}
                required
                autoComplete="country"
                defaultValue={address.country_code || undefined}
                data-testid="country-select"
              />
              <Input
                label="Phone"
                name="phone"
                autoComplete="tel"
                defaultValue={address.phone || undefined}
                data-testid="phone-input"
              />
            </div>
            <div role="alert">
              {formState.error && (
                <div className="text-danger text-small-regular py-2">
                  {formState.error}
                </div>
              )}
            </div>
          </Modal.Body>
          <Modal.Footer>
            <div className="mt-6 flex flex-wrap gap-3">
              <Button
                type="reset"
                variant="secondary"
                onClick={close}
                className="min-h-11"
                data-testid="cancel-button"
              >
                Cancel
              </Button>
              <SubmitButton data-testid="save-button">Save</SubmitButton>
            </div>
          </Modal.Footer>
        </form>
      </Modal>
    </>
  )
}

export default EditAddress
