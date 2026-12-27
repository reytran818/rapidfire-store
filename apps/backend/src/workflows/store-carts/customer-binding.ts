import type { CreateCartWorkflowInputDTO, ICustomerModuleService, UpdateCartWorkflowInputDTO } from "@medusajs/framework/types"
import { MedusaError, Modules, validateEmail } from "@medusajs/framework/utils"
import { createStep, createWorkflow, StepResponse, transform, WorkflowResponse } from "@medusajs/framework/workflows-sdk"
import { acquireLockStep, createCartWorkflow, releaseLockStep, updateCartsStep, updateCartWorkflow } from "@medusajs/medusa/core-flows"

type CustomerInput = { actor_id?: string; cart_id?: string; email?: string | null }

/** The guest of this email. Two carts of one new shopper can get here in the same instant: the slower one takes the guest that the other made. */
export async function guestOf(customers: Pick<ICustomerModuleService, "listCustomers" | "createCustomers">, email: string): Promise<{ id: string }> {
  const find = async () => (await customers.listCustomers({ email, has_account: false }, { take: 1 }))[0]
  return (await find()) ?? customers.createCustomers({ email, has_account: false }).catch(async (error) => {
    const made = await find()
    if (!made) throw error
    return made
  })
}

const resolveStoreCartCustomerStep = createStep("resolve-store-cart-customer", async (input: CustomerInput, { container }) => {
  const customers = container.resolve(Modules.CUSTOMER)
  const carts = container.resolve(Modules.CART)
  const cart = input.cart_id ? await carts.retrieveCart(input.cart_id) : null
  if (cart?.completed_at) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "This cart is already completed", "shopper_refusal")
  const current = cart?.customer_id ? await customers.retrieveCustomer(cart.customer_id) : null
  if (current?.has_account) {
    if (current.id !== input.actor_id) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, "Sign in to update this cart", "shopper_refusal")
    return new StepResponse({ customer_id: current.id })
  }
  // Accounts bind only from the authenticated actor, never the body or email: a new cart, or an existing cart with no
  // customer or a guest (a failed transfer), takes the signed-in account. As a guest's cart, the next person who signs
  // in on this browser would get it, with the address that is saved now.
  if (input.actor_id) return new StepResponse({ customer_id: input.actor_id })
  const email = input.email ?? cart?.email
  if (!email) return new StepResponse({ customer_id: current?.id })
  const validated = validateEmail(email)
  if (current?.email === validated) return new StepResponse({ customer_id: current.id })
  const customer = await guestOf(customers, validated)
  // A guest can be reused by another concurrent checkout. Never delete it blindly on compensation.
  return new StepResponse({ customer_id: customer.id })
})

export const createStoreCartWorkflow = createWorkflow({ name: "create-store-cart", store: false, idempotent: false }, (input: { cart: CreateCartWorkflowInputDTO; actor_id?: string }) => {
  const customer = resolveStoreCartCustomerStep({ actor_id: input.actor_id, email: input.cart.email })
  const data = transform({ input, customer }, ({ input, customer }) => ({ ...input.cart, customer_id: customer.customer_id }))
  const cart = createCartWorkflow.runAsStep({ input: data as never })
  const result = transform({ cart }, ({ cart }) => ({ id: (cart as { id: string }).id }))
  return new WorkflowResponse(result)
})

export const updateStoreCartWorkflow = createWorkflow({ name: "update-store-cart", store: false, idempotent: false }, (input: { cart: UpdateCartWorkflowInputDTO; actor_id?: string }) => {
  // The nested native workflow skips its own locks, so guest binding and native refresh
  // share the same cart lock and updateCartsStep compensates the binding on failure.
  acquireLockStep({ key: input.cart.id, timeout: 15, ttl: 120 })
  const customer = resolveStoreCartCustomerStep({ cart_id: input.cart.id, email: input.cart.email, actor_id: input.actor_id })
  const binding = transform({ input, customer }, ({ input, customer }) => [{ id: input.cart.id, customer_id: customer.customer_id }])
  const bound = updateCartsStep(binding)
  const data = transform({ input, bound }, ({ input }) => {
    const { customer_id: _customerId, ...cart } = input.cart
    return cart
  })
  updateCartWorkflow.runAsStep({ input: data as never })
  releaseLockStep({ key: input.cart.id })
  return new WorkflowResponse(undefined)
})
