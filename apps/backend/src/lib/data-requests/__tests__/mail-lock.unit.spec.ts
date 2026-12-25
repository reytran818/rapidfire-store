import { EventEmitter } from "node:events"
import { asValue } from "@medusajs/framework/awilix"
import { createMedusaContainer } from "@medusajs/framework/utils"
import LockingModule from "@medusajs/medusa/locking"
import { config, fakeContainer } from "../../email/__tests__/fakes"
import { sendEmail } from "../../email/send"
import { serialiseCustomerRequest } from "../routes"
import { installErasureWriteGuards, MAIL_KEYS, PAYMENT_KEYS } from "../writer-guard"

const tick = () => new Promise((resolve) => setTimeout(resolve, 20))

async function realLocking() {
  const providers = createMedusaContainer()
  providers.register({ logger: asValue({ info: jest.fn() }) })
  for (const loader of LockingModule.loaders ?? []) await loader({ container: providers, options: {} } as never)
  return providers.resolve<any>("lp_in-memory")
}
/** The locks of an erasure, as workflows/data-requests/process-data-request.ts takes them. */
const erase = (locking: any, job: () => Promise<void>) =>
  locking.execute(["customer-data:cus_two"], () => locking.execute([...MAIL_KEYS, ...PAYMENT_KEYS], () => locking.execute("data-requests", job)))

// With one key for everything, a mail service that did not answer stopped every cart write of the shop for half a minute per mail.
it("holds up an erasure, but no cart, while the mail service does not answer", async () => {
  const locking = await realLocking()
  const order: string[] = []
  let answer!: () => void
  const cart = { updateCarts: async () => { order.push("cart saved") }, retrieveCart: async () => ({ customer_id: "cus_one" }) }
  const { container } = fakeContainer({}, undefined, {
    locking,
    cart,
    emailLifecycle: { listEmailSuppressions: async () => [] },
    notification: { createNotifications: async () => {
      order.push("mail under way")
      await new Promise<void>((resolve) => { answer = resolve })
      order.push("mail sent")
      return [{ id: "noti_one" }]
    } },
  })
  installErasureWriteGuards(container as never, ["cart", "notification"])

  const mail = sendEmail(container, { to: "buyer@example.com", template: "order-confirmation", idempotencyKey: "order:one", trigger: "order.placed",
    rendered: { subject: "Order", html: "Order", text: "Order", preheader: "Order" } }, config())
  await tick()
  const erasure = erase(locking, async () => { order.push("erased") })
  await tick()

  const res = new EventEmitter()
  await new Promise<void>((resolve) => {
    void serialiseCustomerRequest({ scope: container, originalUrl: "/store/carts/cart_one", method: "POST" } as never, res as never, (async () => {
      await (cart as { updateCarts(row: object): Promise<void> }).updateCarts({ id: "cart_one", email: "buyer@example.com" })
      res.emit("finish")
      resolve()
    }) as never)
  })
  expect(order).toEqual(["mail under way", "cart saved"])

  answer()
  expect(await mail).toEqual({ status: "sent" })
  await erasure
  expect(order).toEqual(["mail under way", "cart saved", "mail sent", "erased"])
})

// The payment service asks the card company inside these calls: one press there stopped every cart, Cash App orders included.
it.each([
  ["createPaymentSession", ["pay_col_one", { provider_id: "pp_card", amount: 10, currency_code: "usd", data: {}, context: {} }]],
  ["updatePaymentSession", [{ id: "payses_one", amount: 10, currency_code: "usd", data: {} }]],
  ["createAccountHolder", [{ provider_id: "pp_card", context: { customer: { id: "cus_one", email: "buyer@example.com" } } }]],
] as [string, unknown[]][])("holds up an erasure, but no other cart, while %s waits for the card company", async (method, args) => {
  const locking = await realLocking()
  const order: string[] = []
  let answer!: () => void
  const payment: Record<string, (...args: unknown[]) => Promise<unknown>> = { [method]: async () => {
    order.push("asks")
    await new Promise<void>((resolve) => { answer = resolve })
    order.push("answered")
    return { id: "payses_one" }
  } }
  const cart = { updateCarts: async (_: object) => { order.push("cart saved") }, retrieveCart: async () => ({ customer_id: "cus_two" }) }
  const { container } = fakeContainer({}, undefined, { locking, cart, payment, emailLifecycle: { listEmailSuppressions: async () => [] } })
  installErasureWriteGuards(container as never, ["cart", "payment"])

  const paying = payment[method](...args)
  await tick()
  const erasure = erase(locking, async () => { order.push("erased") })
  await tick()
  const other = cart.updateCarts({ id: "cart_two", email: "other@example.com" })
  await tick()
  expect(order).toEqual(["asks", "cart saved"])

  answer()
  await Promise.all([paying, other, erasure])
  expect(order).toEqual(["asks", "cart saved", "answered", "erased"])
})
