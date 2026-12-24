import React from "react"

import AddAddress from "../address-card/add-address"
import EditAddress from "../address-card/edit-address-modal"
import { HttpTypes } from "@medusajs/types"

type AddressBookProps = {
  customer: HttpTypes.StoreCustomer
  region: HttpTypes.StoreRegion
  heading: React.ReactNode
}

const AddressBook: React.FC<AddressBookProps> = ({ customer, region, heading }) => {
  const { addresses } = customer
  return (
    <div className="grid gap-4">
      <div className="grid items-end gap-4 desktop:grid-cols-[minmax(0,1fr)_auto]">
        {heading}
        <AddAddress region={region} addresses={addresses} />
      </div>
      <div className="grid gap-4 small:grid-cols-2 empty:hidden">
        {addresses.map((address) => {
          return (
            <EditAddress region={region} address={address} key={address.id} />
          )
        })}
      </div>
    </div>
  )
}

export default AddressBook
