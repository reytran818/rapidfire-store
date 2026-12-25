import { findSuppression } from "../preferences"
import { erasureBlocksEmail, suppressionHash } from "../suppression-hash"
import { sendEmail } from "../send"
import { config, fakeContainer } from "./fakes"

describe("erasure suppression", () => {
  const email = "requester@example.com"
  const row = { id: "supp_example", email: suppressionHash(email), reason: "manual", source: "data-request:cus_example" }
  const svc = { listEmailSuppressions: jest.fn(async (filter) => filter.email === row.email ? [row] : []) }

  it("finds the hash before a raw address suppression, so confirmation cannot lift it", async () => {
    expect(await findSuppression(svc as never, email)).toEqual(row)
  })

  it("blocks every email type, including account and order messages, without recording the recipient", async () => {
    const world = fakeContainer()
    const container = { resolve: (key: string) => key === "emailLifecycle" ? svc : world.container.resolve(key) }
    const result = await sendEmail(container, { to: email, template: "order-confirmation", rendered: { subject: "Order", html: "Order", text: "Order", preheader: "Order" }, idempotencyKey: "order:example", trigger: "order.placed" }, config())
    expect(result).toEqual({ status: "skipped", reason: "data request suppression" })
    expect(world.delivered).toHaveLength(0)
    expect(JSON.stringify(world.logs)).not.toContain(email)
  })

  it("fails closed when suppression cannot be checked and sanitises database errors", async () => {
    await expect(erasureBlocksEmail({ resolve: () => { throw new Error(email) } }, email)).rejects.toThrow("Email suppression unavailable")
  })

  it("holds the hashed recipient lock through the suppression check and actual delivery", async () => {
    const events: string[] = []
    const world = fakeContainer({}, undefined, {
      locking: { execute: async (key: string, job: () => Promise<unknown>) => { expect(key).toEqual(events.length ? `email-data:${suppressionHash(email)}` : expect.stringMatching(/^data-requests:mail:[0-9a-f]$/)); events.push("acquire"); const result = await job(); events.push("release"); return result } },
      emailLifecycle: { listEmailSuppressions: async () => { events.push("suppression"); return [] } },
      notification: { createNotifications: async () => { events.push("delivery"); return [{ id: "noti_example" }] } },
    })
    await sendEmail(world.container, { to: email, template: "order-confirmation", rendered: { subject: "Order", html: "Order", text: "Order", preheader: "Order" }, idempotencyKey: "order:example", trigger: "order.placed" }, config())
    expect(events).toEqual(["acquire", "acquire", "suppression", "delivery", "release", "release"])
  })
})
