import { matchRoute } from "../../staff/route-policy"
import { roleCan } from "../../staff/roles"
import { blockErasedCustomer, serialiseCustomerRequest } from "../routes"
import { EventEmitter } from "node:events"
import { hasDataRequestRole } from "../access"
import { createMedusaContainer, MedusaError } from "@medusajs/framework/utils"
import { asValue } from "@medusajs/framework/awilix"
import LockingModule from "@medusajs/locking"

describe("data request access", () => {
  it("requires an assigned human role even for legacy full-access accounts", () => {
    expect(hasDataRequestRole("owner")).toBe(true)
    expect(hasDataRequestRole("manager")).toBe(true)
    for (const role of ["legacy_full", "support", "unknown", null]) expect(hasDataRequestRole(role)).toBe(false)
  })
  it("allows only owner and manager permissions for both reads and writes", () => {
    for (const method of ["GET", "POST"]) {
      const permission = matchRoute(method, "/admin/data-requests").permission!
      expect(matchRoute(method, "/admin/data-requests").policy).not.toBeNull()
      for (const role of ["owner", "manager"]) expect(roleCan(role, permission)).toBe(true)
      for (const role of ["fulfilment", "support", "accountant", null]) expect(roleCan(role, permission)).toBe(false)
    }
  })

  it("blocks previously issued customer tokens using a database tombstone", async () => {
    const next = jest.fn()
    const req = { auth_context: { actor_type: "customer", actor_id: "cus_example" }, scope: { resolve: () => ({ listEmailSuppressions: async () => [{ id: "supp_example" }] }) } }
    await blockErasedCustomer(req as never, {} as never, next)
    expect(next.mock.calls[0][0].message).toBe("This customer account has been removed")
  })

  it("does not interfere with guests and fails closed on a database outage", async () => {
    const guest = jest.fn()
    await blockErasedCustomer({} as never, {} as never, guest)
    expect(guest).toHaveBeenCalledWith()
    const next = jest.fn()
    const req = { auth_context: { actor_type: "customer", actor_id: "cus_example" }, scope: { resolve: () => { throw new Error("requester@example.com") } } }
    await blockErasedCustomer(req as never, {} as never, next)
    expect(next.mock.calls[0][0].message).toBe("Customer account status unavailable")
  })

  it("holds a shared customer lock until a profile response finishes", async () => {
    const events: string[] = []
    const response = new EventEmitter()
    const next = jest.fn(() => { events.push("route"); response.emit("finish") })
    const scope = { resolve: (key: string) => key === "locking" ? { execute: async (keys: string[] | string, job: () => Promise<void>) => { if (Array.isArray(keys)) expect(keys).toContain("customer-data:cus_example"); events.push("acquire"); await job(); events.push("release") } } : { listEmailSuppressions: async () => [] } }
    await serialiseCustomerRequest({ auth_context: { actor_type: "customer", actor_id: "cus_example" }, scope, originalUrl: "/store/customers/me", method: "POST" } as never, response as never, next)
    expect(events).toEqual(["acquire", "route", "release"])
    expect(response.listenerCount("close")).toBe(0)
  })

  it("locks a guest cart as well as its customer before a write", async () => {
    const response = new EventEmitter()
    const execute = jest.fn(async (_keys: string[] | string, job: () => Promise<void>) => job())
    const scope = { resolve: (key: string) => key === "locking" ? { execute } : key === "cart" ? { retrieveCart: async () => ({ customer_id: "cus_example" }) } : { listEmailSuppressions: async () => [] } }
    await serialiseCustomerRequest({ scope, originalUrl: "/store/carts/cart_example/complete", method: "POST" } as never, response as never, (() => response.emit("finish")) as never)
    expect(execute.mock.calls).toHaveLength(1)
    expect(execute.mock.calls[0][0]).toEqual(["cart-data:cart_example", "customer-data:cus_example"])
  })

  it("locks the cart that the hand-over to the main store names in its body, and none for a question about it", async () => {
    const execute = jest.fn(async (_keys: string[] | string, job: () => Promise<void>) => job())
    const scope = { resolve: (key: string) => key === "locking" ? { execute } : key === "cart" ? { retrieveCart: async () => ({ customer_id: "cus_example" }) } : { listEmailSuppressions: async () => [] } }
    const ask = async (originalUrl: string, body: unknown) => {
      const response = new EventEmitter()
      const next = jest.fn(() => response.emit("finish"))
      await serialiseCustomerRequest({ scope, originalUrl, method: "POST", body } as never, response as never, next as never)
      expect(next).toHaveBeenCalledWith()
    }
    // The router takes the first two for the same address. The others get a 404 there, and one lock too many does no harm.
    const same = ["/store/forward-checkout", "/Store/Forward-Checkout/?x=1", "/store/forward%2Dcheckout", "/%73tore/forward-checkout"]
    for (const url of same) await ask(url, { cart_id: "cart_example" })
    expect(execute.mock.calls.map(([keys]) => keys)).toEqual(same.map(() => ["cart-data:cart_example", "customer-data:cus_example"]))
    execute.mockClear()
    await ask("/store/forward-checkout/status", { cart_id: "cart_example" })
    await ask("/store/forward-checkout", {})
    expect(execute).not.toHaveBeenCalled()
  })

  it("lets nothing of a signed-in customer wait for how the payment at the main store stands, and tells an erased one nothing", async () => {
    const execute = jest.fn(async (_keys: string[] | string, job: () => Promise<void>) => job())
    let erased = false
    const listEmailSuppressions = async (filters: unknown) => (erased && JSON.stringify(filters).includes("data-request:cus_example") ? [{ id: "supp_example" }] : [])
    let owner: string | null = "cus_example"
    const scope = { resolve: (key: string) => key === "locking" ? { execute } : key === "cart" ? { listCarts: async () => [{ customer_id: owner }] } : key === "customer" ? { listCustomers: async ({ id }: { id: string }) => (id === "cus_other" ? [{ id }] : []) } : { listEmailSuppressions } }
    const ask = async (originalUrl: string) => {
      const response = new EventEmitter()
      const next = jest.fn(() => response.emit("finish"))
      await serialiseCustomerRequest({ auth_context: { actor_type: "customer", actor_id: "cus_example" }, scope, originalUrl, method: "POST", body: { cart_id: "cart_example" } } as never, response as never, next as never)
      return next.mock.calls as unknown[][]
    }
    for (const url of ["/store/forward-checkout/status", "/Store/Forward-Checkout/Status/?x=1"]) expect(await ask(url)).toEqual([[]])
    expect(execute).not.toHaveBeenCalled()
    // Sending the cart there is a write like any other.
    expect(await ask("/store/forward-checkout")).toEqual([[]])
    expect(execute.mock.calls.map(([keys]) => keys)).toEqual([["cart-data:cart_example", "customer-data:cus_example"]])
    // Nor is there a cart of another account to send, while the one of a guest, or of nobody yet, is fine.
    owner = "cus_other"
    for (const url of ["/store/forward-checkout", "/store/carts/cart_example"]) expect(await ask(url)).toEqual([[expect.objectContaining({ type: "not_found", message: "Cart not found" })]])
    for (owner of ["cus_guest", null]) expect(await ask("/store/carts/cart_example")).toEqual([[]])
    erased = true
    expect(await ask("/store/forward-checkout/status")).toEqual([[expect.objectContaining({ message: "This customer account has been removed" })]])
  })

  it("locks a cart however its address is written, and stops at none that cannot be read", async () => {
    const execute = jest.fn(async (_keys: string[] | string, job: () => Promise<void>) => job())
    const scope = { resolve: (key: string) => key === "locking" ? { execute } : key === "cart" ? { retrieveCart: async () => ({ customer_id: undefined }) } : { listEmailSuppressions: async () => [] } }
    const ask = async (originalUrl: string) => {
      const response = new EventEmitter()
      const next = jest.fn(() => response.emit("finish"))
      await serialiseCustomerRequest({ scope, originalUrl, method: "POST" } as never, response as never, next as never)
      expect(next).toHaveBeenCalledWith()
    }
    const same = ["/store/carts/cart_example/complete", "/STORE/Carts/cart_example/Complete", "/store/carts/%63art_example/complete", "/store/%63arts/cart_example"]
    for (const url of same) await ask(url)
    expect(execute.mock.calls.map(([keys]) => keys)).toEqual(same.map(() => ["cart-data:cart_example"]))
    execute.mockClear()
    await ask("/store/carts/%zz/complete")
    expect(execute).not.toHaveBeenCalled()
  })

  it("locks the cart that a new payment here is for, although its address names only the collection", async () => {
    const execute = jest.fn(async (_keys: string[] | string, job: () => Promise<void>) => job())
    const graph = jest.fn(async ({ filters }: { filters: { id: string } }) => ({ data: filters.id === "pay_col_1" ? [{ id: "pay_col_1", cart: { id: "cart_example" } }] : [{ id: filters.id, cart: null }] }))
    const scope = { resolve: (key: string) => key === "locking" ? { execute } : key === "query" ? { graph } : key === "cart" ? { retrieveCart: async () => ({ customer_id: "cus_example" }) } : { listEmailSuppressions: async () => [] } }
    const start = async (originalUrl: string) => {
      const response = new EventEmitter()
      const next = jest.fn(() => response.emit("finish"))
      await serialiseCustomerRequest({ scope, originalUrl, method: "POST", body: { provider_id: "pp_crypto_default" } } as never, response as never, next as never)
      return next.mock.calls as unknown[][]
    }
    expect(await start("/store/payment-collections/pay_col_1/payment-sessions")).toEqual([[]])
    expect(execute.mock.calls.map(([keys]) => keys)).toEqual([["cart-data:cart_example", "customer-data:cus_example"]])
    // The collection of an order, for example: there is no cart to protect.
    execute.mockClear()
    expect(await start("/store/payment-collections/pay_col_2/payment-sessions/")).toEqual([[]])
    expect(execute).not.toHaveBeenCalled()
    // Nobody pays without the lock because the cart could not be read.
    graph.mockRejectedValueOnce(new Error("database gone"))
    expect(await start("/store/payment-collections/pay_col_1/payment-sessions")).toEqual([[expect.objectContaining({ message: "Customer account status unavailable" })]])
  })

  it("does not release a write lock just because the client disconnected", async () => {
    const response = new EventEmitter()
    let released = false
    const scope = { resolve: (key: string) => key === "locking" ? { execute: async (_keys: string[] | string, job: () => Promise<void>) => { await job(); released = true } } : { listEmailSuppressions: async () => [] } }
    const running = serialiseCustomerRequest({ scope, auth_context: { actor_type: "customer", actor_id: "cus_example" }, originalUrl: "/store/customers/me" } as never, response as never, (() => response.emit("close")) as never)
    await new Promise((resolve) => setImmediate(resolve))
    expect(released).toBe(false)
    response.emit("finish")
    await running
    expect(released).toBe(true)
  })

  // Finding 1: the real in-memory locking provider is an exclusive mutex per key.
  async function realLocking() {
    const providers = createMedusaContainer()
    providers.register({ logger: asValue({ info: jest.fn() }) })
    for (const loader of LockingModule.loaders ?? []) await loader({ container: providers, options: {} } as never)
    return providers.resolve<any>("lp_in-memory")
  }
  const tick = () => new Promise((resolve) => setImmediate(resolve))
  function storeScope(locking: any) {
    const carts: Record<string, string | null> = { cart_a: null, cart_b: null }
    return { resolve: (key: string) => key === "locking" ? locking : key === "cart" ? { retrieveCart: async (id: string) => ({ customer_id: carts[id] }) } : { listEmailSuppressions: async () => [] } }
  }

  it("two requests on different carts do not wait on each other", async () => {
    const lockingProvider = await realLocking()
    // Adapter with the module's execute(keys, job) shape over the installed provider.
    const locking = { execute: async (keys: string | string[], job: () => Promise<unknown>) => {
      const list = [...(Array.isArray(keys) ? keys : [keys])]
      const run = async (i: number): Promise<unknown> => i === list.length ? job() : lockingProvider.execute(list[i], () => run(i + 1), { ownerId: `o${Math.random()}` })
      return run(0)
    } }
    const scope = storeScope(locking)
    const resA = new EventEmitter()
    const resB = new EventEmitter()
    const started: string[] = []
    const a = serialiseCustomerRequest({ scope, originalUrl: "/store/carts/cart_a/complete", method: "POST" } as never, resA as never, (() => { started.push("a") }) as never)
    await tick()
    const b = serialiseCustomerRequest({ scope, originalUrl: "/store/carts/cart_b", method: "GET" } as never, resB as never, (() => { started.push("b") }) as never)
    await tick()
    expect(started).toEqual(["a", "b"]) // b started while a's response is still open
    resB.emit("finish")
    resA.emit("finish")
    await Promise.all([a, b])
  })

  it("a beacon with no cart or customer takes no lock at all", async () => {
    const execute = jest.fn()
    const next = jest.fn()
    const scope = { resolve: (key: string) => key === "locking" ? { execute } : { listEmailSuppressions: async () => [] } }
    await serialiseCustomerRequest({ scope, originalUrl: "/store/visitor-events", method: "POST", body: { events: [] } } as never, new EventEmitter() as never, next)
    expect(execute).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledWith()
  })

  it("does not call next a second time when next throws synchronously", async () => {
    const scope = { resolve: (key: string) => key === "locking" ? { execute: async (_k: unknown, job: () => Promise<unknown>) => job() } : { listEmailSuppressions: async () => [] } }
    const next = jest.fn(() => { throw new Error("handler blew up") })
    await serialiseCustomerRequest({ scope, originalUrl: "/store/visitor-events", method: "POST", body: { events: [] } } as never, new EventEmitter() as never, next as never)
    expect(next).toHaveBeenCalledTimes(1)
    const resKeyed = new EventEmitter()
    const nextKeyed = jest.fn(() => { throw new Error("handler blew up") })
    const p = serialiseCustomerRequest({ scope, auth_context: { actor_type: "customer", actor_id: "cus_z" }, originalUrl: "/store/customers/me", method: "POST", body: {} } as never, resKeyed as never, nextKeyed as never)
    await new Promise((r) => setImmediate(r))
    resKeyed.emit("finish")
    await p
    expect(nextKeyed).toHaveBeenCalledTimes(1)
  })

  it("erasure of a customer waits for an in-flight write on that customer, and never takes the global lock first", async () => {
    const lockingProvider = await realLocking()
    const order: string[] = []
    const locking = { execute: async (keys: string | string[], job: () => Promise<unknown>) => {
      const list = [...(Array.isArray(keys) ? keys : [keys])]
      const run = async (i: number): Promise<unknown> => i === list.length ? job() : lockingProvider.execute(list[i], () => run(i + 1), { ownerId: `o${Math.random()}` })
      return run(0)
    } }
    const scope = storeScope(locking)
    const res = new EventEmitter()
    const write = serialiseCustomerRequest({ scope, auth_context: { actor_type: "customer", actor_id: "cus_x" }, originalUrl: "/store/customers/me", method: "POST" } as never, res as never, (() => { order.push("write started") }) as never)
    await tick()
    // Erasure order: subject keys, then the global boundary.
    const erase = locking.execute(["customer-data:cus_x"], () => locking.execute("data-requests", async () => { order.push("erasure ran") }))
    await tick()
    expect(order).toEqual(["write started"])
    res.emit("finish")
    await write
    await erase
    expect(order).toEqual(["write started", "erasure ran"])
  })
  // QA walk finding 3: three simultaneous completes of one cart. The loser that waits out the per-cart lock gets an honest,
  // retryable 409 (the same CONFLICT Medusa's own cart lock answers when completion is already running), never a claim
  // that the account status is unavailable. A real lookup failure still fails closed.
  it("answers lock contention on a cart with a retryable conflict, not an account error", async () => {
    const { MedusaError } = await import("@medusajs/framework/utils")
    const lockingProvider = await realLocking()
    const timeouts: unknown[] = []
    const locking = { execute: async (keys: string | string[], job: () => Promise<unknown>, options?: { timeout?: number; expire?: number }) => {
      timeouts.push(options)
      const list = [...(Array.isArray(keys) ? keys : [keys])]
      // The route asks for 10 s; the real provider is given 50 ms so the test does not wait.
      const run = async (i: number): Promise<unknown> => i === list.length ? job() : lockingProvider.execute(list[i], () => run(i + 1), { ownerId: `o${Math.random()}`, timeout: 0.05 })
      return run(0)
    } }
    const scope = storeScope(locking)
    const first = new EventEmitter()
    const firstNext = jest.fn()
    const holder = serialiseCustomerRequest({ scope, originalUrl: "/store/carts/cart_a/complete", method: "POST" } as never, first as never, firstNext as never)
    await tick()
    expect(firstNext).toHaveBeenCalledWith()
    const loserNext = jest.fn()
    await serialiseCustomerRequest({ scope, originalUrl: "/store/carts/cart_a/complete", method: "POST" } as never, new EventEmitter() as never, loserNext as never)
    // The lease (expire) is how long a cart stays shut when the server dies in the middle of a request.
    expect(timeouts).toEqual([{ timeout: 10, expire: 60 }, { timeout: 10, expire: 60 }])
    expect(loserNext).toHaveBeenCalledTimes(1)
    const error = loserNext.mock.calls[0][0]
    expect(error).toBeInstanceOf(MedusaError)
    expect(error.type).toBe(MedusaError.Types.CONFLICT)
    expect(error.message).not.toMatch(/status unavailable/i)
    first.emit("finish")
    await holder
  })

  it("still fails closed when the cart owner cannot be read", async () => {
    const execute = jest.fn()
    const next = jest.fn()
    const scope = { resolve: (key: string) => key === "locking" ? { execute } : key === "cart" ? { retrieveCart: async () => { throw new Error("db down") } } : { listEmailSuppressions: async () => [] } }
    await serialiseCustomerRequest({ scope, originalUrl: "/store/carts/cart_a/complete", method: "POST" } as never, new EventEmitter() as never, next)
    expect(execute).not.toHaveBeenCalled()
    expect(next.mock.calls[0][0].type).toBe("unexpected_state")
    expect(next.mock.calls[0][0].message).toBe("Customer account status unavailable")
  })

  it("still fails closed when the lock provider fails for another reason", async () => {
    const next = jest.fn()
    const scope = { resolve: (key: string) => key === "locking" ? { execute: async () => { throw new Error("redis unreachable") } } : { listEmailSuppressions: async () => [] } }
    await serialiseCustomerRequest({ scope, auth_context: { actor_type: "customer", actor_id: "cus_y" }, originalUrl: "/store/customers/me", method: "POST" } as never, new EventEmitter() as never, next)
    expect(next.mock.calls[0][0].type).toBe("unexpected_state")
  })
  describe("a cart that does not exist", () => {
    const missing = () => new MedusaError(MedusaError.Types.NOT_FOUND, "Cart id: cart_gone was not found")
    const run = async (method: string, url: string, retrieveCart: () => Promise<unknown>, suppressions: () => Promise<unknown[]> = async () => []) => {
      const execute = jest.fn()
      const next = jest.fn()
      const scope = { resolve: (key: string) => key === "locking" ? { execute } : key === "cart" ? { retrieveCart } : { listEmailSuppressions: suppressions } }
      await serialiseCustomerRequest({ scope, originalUrl: url, method } as never, new EventEmitter() as never, next)
      return { execute, next }
    }
    const cases: Array<[string, string]> = [
      ["GET", "/store/carts/cart_gone"],
      ["POST", "/store/carts/cart_gone"],
      ["POST", "/store/carts/cart_gone/line-items"],
      ["POST", "/store/carts/cart_gone/complete"],
      ["GET", "/store/carts/cart_gone/store-credit?x=1"],
    ]
    it.each(cases)("answers 404 for %s %s: next once, no lock, no handler", async (method, url) => {
      const { execute, next } = await run(method, url, async () => { throw missing() })
      expect(execute).not.toHaveBeenCalled()
      expect(next).toHaveBeenCalledTimes(1)
      const error = next.mock.calls[0][0]
      expect(error).toBeInstanceOf(MedusaError)
      expect(error.type).toBe("not_found")
      expect(error.message).toBe("Cart not found")
    })
    it("gives the same answer whatever the module said, and no customer or erasure hint", async () => {
      const a = (await run("GET", "/store/carts/cart_gone", async () => { throw missing() })).next.mock.calls[0][0]
      const b = (await run("GET", "/store/carts/cart_never", async () => { throw new MedusaError(MedusaError.Types.NOT_FOUND, "Cart id: cart_never was not found, cus_x") })).next.mock.calls[0][0]
      expect([a.type, a.message]).toEqual([b.type, b.message])
      expect(a.message).not.toMatch(/cart_|cus_|account|removed/i)
    })
    it("does not match on message text: only the NOT_FOUND type", async () => {
      for (const error of [new Error("not found"), new MedusaError(MedusaError.Types.INVALID_DATA, "Cart not found"), new MedusaError(MedusaError.Types.DB_ERROR, "not_found")]) {
        const { execute, next } = await run("POST", "/store/carts/cart_a/complete", async () => { throw error })
        expect(execute).not.toHaveBeenCalled()
        expect(next).toHaveBeenCalledTimes(1)
        expect(next.mock.calls[0][0].type).toBe("unexpected_state")
        expect(next.mock.calls[0][0].message).toBe("Customer account status unavailable")
      }
    })
    it("does not turn a NOT_FOUND from a later step into a 404 or let the request through", async () => {
      const response = new EventEmitter()
      const next = jest.fn()
      const execute = jest.fn(async (_keys: string[] | string, job: () => Promise<void>) => job())
      const scope = { resolve: (key: string) => key === "locking" ? { execute } : key === "cart" ? { retrieveCart: async () => ({ customer_id: "cus_example" }) } : { listEmailSuppressions: async () => { throw missing() } } }
      await serialiseCustomerRequest({ scope, originalUrl: "/store/carts/cart_a", method: "POST" } as never, response as never, next)
      expect(next).toHaveBeenCalledTimes(1)
      expect(next.mock.calls[0][0].type).toBe("unexpected_state")
      const guarded = jest.fn()
      const scope2 = { resolve: (key: string) => key === "locking" ? { execute: async () => { throw missing() } } : key === "cart" ? { retrieveCart: async () => ({ customer_id: "cus_example" }) } : { listEmailSuppressions: async () => [] } }
      await serialiseCustomerRequest({ scope: scope2, originalUrl: "/store/carts/cart_a", method: "POST" } as never, new EventEmitter() as never, guarded)
      expect(guarded).toHaveBeenCalledTimes(1)
      expect(guarded.mock.calls[0][0].type).toBe("unexpected_state")
    })
    it("a signed-in customer skips the lookup", async () => {
      const retrieveCart = jest.fn(async () => { throw missing() })
      const response = new EventEmitter()
      const execute = jest.fn(async (_keys: string[] | string, job: () => Promise<void>) => job())
      const scope = { resolve: (key: string) => key === "locking" ? { execute } : key === "cart" ? { retrieveCart } : { listEmailSuppressions: async () => [] } }
      await serialiseCustomerRequest({ scope, auth_context: { actor_type: "customer", actor_id: "cus_example" }, originalUrl: "/store/carts/cart_gone", method: "GET" } as never, response as never, (() => response.emit("finish")) as never)
      expect(retrieveCart).not.toHaveBeenCalled()
    })
  })
})
