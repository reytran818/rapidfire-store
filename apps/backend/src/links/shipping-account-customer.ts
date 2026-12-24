import { defineLink } from "@medusajs/framework/utils"
import CustomerModule from "@medusajs/medusa/customer"
import ShippingAccountModule from "../modules/shipping-account"

// Every shipping account ever used for a customer account (registered customers; guests are grouped by match keys).
export default defineLink(
  { linkable: CustomerModule.linkable.customer, isList: true },
  { linkable: ShippingAccountModule.linkable.shippingAccount, isList: true }
)
