import { ContainerRegistrationKeys, createMedusaContainer, Modules } from "@medusajs/framework/utils"
import { POST as create } from "../route"
import { GET as getRoute, POST as update } from "../[id]/route"
import middlewares from "../../../middlewares"

// Keep the installed vulnerable resolver and cart preparation steps. Omit unrelated pricing,
// tax and inventory work from these route regressions; the native workflows remain in production.
jest.mock("@medusajs/core-flows", () => {
  const actual = jest.requireActual("@medusajs/core-flows")
  const sdk = jest.requireActual("@medusajs/framework/workflows-sdk")
  const { Modules } = jest.requireActual("@medusajs/framework/utils")
  const save = sdk.createStep("test-save-store-cart", async (data: any, { container }: any) => {
    const service = container.resolve(Modules.CART)
    const cart = data.id ? (await service.updateCarts([data]))[0] : (await service.createCarts([data]))[0]
    return new sdk.StepResponse(cart)
  })
  const create = sdk.createWorkflow("test-native-store-cart-create", (input: any) => {
    const customer = actual.findOrCreateCustomerStep({ customerId: input.customer_id, email: input.email })
    const data = sdk.transform({ input, customer }, ({ input, customer }: any) => ({ ...input, customer_id: customer.customer?.id }))
    return new sdk.WorkflowResponse(save(data))
  })
  const update = sdk.createWorkflow("test-native-store-cart-update", (input: any) => {
    const cart = actual.useQueryGraphStep({ entity: "cart", fields: ["*"], filters: { id: input.id }, options: { isList: false } })
    const customer = actual.findOrCreateCustomerStep({ customerId: cart.data.customer_id, email: input.email })
    const data = actual.prepareCartToUpdateStep({ input, cartToUpdate: cart.data, customer, region: null, salesChannel: null })
    return new sdk.WorkflowResponse(save(data))
  })
  return { ...actual, createCartWorkflow: create, updateCartWorkflow: update }
})

async function get(req: any, res: any) {
  const route = middlewares.routes?.find((route) => route.matcher === "/store/carts*")
  expect(route).toBeDefined()
  const middleware = route!.middlewares!.find((middleware) => middleware.name === "publicCartResponse")!
  expect(middleware).toBeDefined()
  middleware(req, res, () => {})
  await getRoute(req, res)
}

function fixture() {
  const customers: any[] = [{ id: "cus_account", email: "buyer@example.com", has_account: true, first_name: "Private", metadata: { private: true } }]
  let cart: any = { id: "cart_test", customer_id: null, email: null, region: null }
  const scope = createMedusaContainer()
  const customer = {
    listCustomers: jest.fn(async (filter: any) => customers.filter((row) => Object.entries(filter).every(([k, v]) => row[k] === v))),
    retrieveCustomer: jest.fn(async (id: string) => customers.find((row) => row.id === id)),
    createCustomers: jest.fn(async (data: any) => {
      const row = { id: `cus_guest_${customers.length}`, has_account: false, ...data }
      customers.push(row)
      return row
    }),
    deleteCustomers: jest.fn(async () => {}),
  }
  const cartService = {
    retrieveCart: async () => ({ ...cart }),
    listCarts: async () => [{ ...cart }], listAddresses: async () => [], updateAddresses: async () => [],
    createCarts: async (rows: any[]) => {
      cart = { ...cart, ...rows[0] }
      return [cart]
    },
    updateCarts: async (rows: any[]) => {
      cart = { ...cart, ...rows[0] }
      return [cart]
    },
  }
  const services: Record<string, unknown> = {
    [Modules.CUSTOMER]: customer, [Modules.CART]: cartService,
    [Modules.LOCKING]: { acquire: async () => {}, release: async () => true },
    [ContainerRegistrationKeys.QUERY]: { graph: async () => ({ data: [{ ...cart }] }) },
    [ContainerRegistrationKeys.REMOTE_QUERY]: async () => [{ ...cart, customer: customers.find((row) => row.id === cart.customer_id) }],
    [Modules.WORKFLOW_ENGINE]: { run: async (_id: string, args: any) => require("@medusajs/core-flows").updateCartWorkflow(scope).run(args) },
  }
  for (const [key, value] of Object.entries(services)) scope.register(key, { resolve: () => value })
  const request = (body: any = {}, actor?: string) => ({ scope, params: { id: cart.id }, body, validatedBody: body,
    queryConfig: { fields: ["*customer"] }, auth_context: actor ? { actor_id: actor, actor_type: "customer" } : undefined })
  const response = () => {
    const sent = jest.fn()
    const res = { json: sent, sent, status: jest.fn() }
    res.status.mockReturnValue(res)
    return res
  }
  return { customers, customer, request, response, cart: () => cart }
}

it("creates an anonymous cart for a registered email with a guest customer only", async () => {
  const f = fixture()
  const res = f.response()
  await create(f.request({ email: "buyer@example.com", region_id: "reg_test" }) as never, res as never)
  expect(f.cart().customer_id).not.toBe("cus_account")
  expect(f.customers.find((c) => c.id === f.cart().customer_id)?.has_account).toBe(false)
  expect(JSON.stringify(res.sent.mock.calls)).not.toContain("Private")
})

it.each([false, true])("updates anonymous email without adopting the matching account, existing guest=%s", async (guest) => {
  const f = fixture()
  if (guest) {
    f.customers.push({ id: "cus_guest_old", email: "old@example.com", has_account: false })
    Object.assign(f.cart(), { customer_id: "cus_guest_old", email: "old@example.com" })
  }
  await update(f.request({ email: "buyer@example.com" }) as never, f.response() as never)
  expect(f.customers.find((c) => c.id === f.cart().customer_id)?.has_account).toBe(false)
  expect(f.cart().email).toBe("buyer@example.com")
})

// Two tabs of a new shopper: the other cart made the guest after this one had looked for it.
it("takes the guest that another cart made in the same instant", async () => {
  const f = fixture()
  f.customer.createCustomers.mockImplementationOnce(async (data) => {
    f.customers.push({ id: "cus_guest_other", ...data })
    throw new Error("Customer with email: new@example.com, has_account: false, already exists.")
  })
  await update(f.request({ email: "new@example.com" }) as never, f.response() as never)
  expect(f.cart()).toMatchObject({ customer_id: "cus_guest_other", email: "new@example.com" })
  expect(f.customers.filter(({ email }) => email === "new@example.com")).toEqual([{ id: "cus_guest_other", email: "new@example.com", has_account: false }])
})

it("binds the registered customer only from authenticated identity", async () => {
  const f = fixture()
  await create(f.request({ email: "buyer@example.com" }, "cus_account") as never, f.response() as never)
  expect(f.cart().customer_id).toBe("cus_account")
})

it.each([undefined, "cus_other"])("withholds a preexisting registered cart customer from identity %s", async (actor) => {
  const f = fixture()
  Object.assign(f.cart(), { customer_id: "cus_account", email: "buyer@example.com" })
  const res = f.response()
  await get(f.request({}, actor) as never, res as never)
  expect(JSON.stringify(res.sent.mock.calls)).not.toContain("Private")
})

it.each([undefined, "cus_other"])("refuses updates of an account cart without matching identity %s", async (actor) => {
  const f = fixture()
  Object.assign(f.cart(), { customer_id: "cus_account", email: "buyer@example.com" })
  await expect(update(f.request({ email: "other@example.com" }, actor) as never, f.response() as never)).rejects.toMatchObject({ message: expect.stringContaining("Sign in") })
  expect(f.cart().customer_id).toBe("cus_account")
})

it("ignores a forged account id on anonymous cart creation", async () => {
  const f = fixture()
  await create(f.request({ email: "buyer@example.com", customer_id: "cus_account" }) as never, f.response() as never)
  expect(f.cart().customer_id).not.toBe("cus_account")
})

it("keeps the matching authenticated account projection", async () => {
  const f = fixture()
  Object.assign(f.cart(), { customer_id: "cus_account", email: "buyer@example.com" })
  const res = f.response()
  await get(f.request({}, "cus_account") as never, res as never)
  expect(res.sent.mock.calls[0][0].cart.customer.id).toBe("cus_account")
})

it("keeps account binding when its authenticated owner changes the checkout contact email", async () => {
  const f = fixture()
  Object.assign(f.cart(), { customer_id: "cus_account", email: "buyer@example.com" })
  await update(f.request({ email: "checkout@example.com" }, "cus_account") as never, f.response() as never)
  expect(f.cart().customer_id).toBe("cus_account")
  expect(f.cart().email).toBe("checkout@example.com")
})

it.each(["buyer@example.com", "other@example.com"])("binds a signed-in actor to an unowned cart, never a guest twin, when email is %s", async (email) => {
  const f = fixture()
  await update(f.request({ email }, "cus_account") as never, f.response() as never)
  expect(f.cart().customer_id).toBe("cus_account")
  expect(f.customers.some((c) => c.has_account === false)).toBe(false)
  expect(f.cart().email).toBe(email)
})

// The move at the sign-in failed, so the cart still has the guest. What the customer saves now must not stay in a guest's cart.
it("gives a guest's cart to the account that saves something in it", async () => {
  const f = fixture()
  f.customers.push({ id: "cus_guest_old", email: "old@example.com", has_account: false })
  Object.assign(f.cart(), { customer_id: "cus_guest_old", email: "old@example.com" })
  await update(f.request({ email: "buyer@example.com" }, "cus_account") as never, f.response() as never)
  expect(f.cart().customer_id).toBe("cus_account")
})
