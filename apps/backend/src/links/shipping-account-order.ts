import { defineLink } from "@medusajs/framework/utils"
import OrderModule from "@medusajs/medusa/order"
import ShippingAccountModule from "../modules/shipping-account"

// Each order ships on one shipping account; an account has many orders. Staff only: the store order routes
// allow-list their fields, so this relation is never reachable from /store (see shipping-accounts tests).
export default defineLink(ShippingAccountModule.linkable.shippingAccount, {
  linkable: OrderModule.linkable.order,
  isList: true,
})
