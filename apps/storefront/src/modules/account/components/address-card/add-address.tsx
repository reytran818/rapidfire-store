"use client"

import { useCurrentActionState } from "@lib/hooks/use-current-action-state"

import { withClientFallback } from "@lib/util/client-action"
import { keepEntries } from "@lib/util/keep-entries"

import ActionButton from "@modules/design/components/action-button"
import { Plus } from "@medusajs/icons"
import { Button } from "@modules/common/components/ui"
import { useEffect, useState } from "react"

import { addCustomerAddress } from "@lib/data/customer"
import useToggleState from "@lib/hooks/use-toggle-state"
import { HttpTypes } from "@medusajs/types"
import { SubmitButton } from "@modules/checkout/components/submit-button"
import Modal from "@modules/common/components/modal"
import AddressDialogFields, { useAddressGuard } from "./dialog-fields"
import AddressModalTitle from "./address-modal-title"

const AddAddress = ({
  region,
}: {
  region: HttpTypes.StoreRegion
  addresses: HttpTypes.StoreCustomerAddress[]
}) => {
  const [successState, setSuccessState] = useState(false)
  const { state, open, close: closeModal } = useToggleState(false)
  const guard = useAddressGuard()

  const [formState, formAction] = useCurrentActionState(withClientFallback(addCustomerAddress, { success: false, error: "We could not save that address. Please try again." }), {
    success: false,
    error: null,
  } as { success: boolean; error: string | null }, [state])

  const close = () => {
    setSuccessState(false)
    guard.reset()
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

  return (
    <>
      <ActionButton onClick={open} data-testid="add-address-button" leading={<Plus />}>
        Add address
      </ActionButton>

      <Modal isOpen={state} close={close} data-testid="add-address-modal">
        <AddressModalTitle close={close}>Add address</AddressModalTitle>
        <form action={formAction} ref={keepEntries} onSubmit={guard.onSubmit} onChange={guard.onChange} noValidate className="rf-address-dialog-form">
          <Modal.Body>
            <AddressDialogFields region={region} errors={guard.errors} />
            {formState.error && (
              <div
                className="text-danger text-small-regular py-2"
                role="alert"
                data-testid="address-error"
              >
                {formState.error}
              </div>
            )}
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

export default AddAddress
