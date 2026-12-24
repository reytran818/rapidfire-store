import { withDataWriteLock } from "../../data-requests/writer-guard"
import { sendMarketingEmail } from "../marketing"
import { ensurePreference, unsubscribePreference } from "../preferences"
import { config, fakeContainer } from "./fakes"
import { fakeLifecycleService } from "./lifecycle-fakes"

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

function world() {
  const lifecycle = fakeLifecycleService()
  let tail = Promise.resolve()
  const locking = {
    execute: async (key: string, job: () => Promise<unknown>) => {
      if (key !== "data-requests") return job()
      const before = tail
      const released = deferred()
      tail = released.promise
      await before
      try { return await job() }
      finally { released.resolve() }
    },
  }
  const w = fakeContainer({}, undefined, { emailLifecycle: lifecycle.service, locking })
  const send = () => sendMarketingEmail(w.container, {
    to: "subscriber@example.com", kind: "marketing", template: "store-news", idempotencyKey: "campaign:race",
    trigger: "campaign", reason: "Confirmed subscription",
    render: () => ({ subject: "Store news", preheader: "Store news", html: "<p>Store news</p>", text: "Store news" }),
  }, config())
  return { ...w, lifecycle, send }
}

beforeAll(() => { process.env.EMAIL_TOKEN_SECRET = "unit-test-secret-0123456789" })
afterAll(() => { delete process.env.EMAIL_TOKEN_SECRET })

it("keeps unsubscribe from completing between successful eligibility and dispatch", async () => {
  const w = world()
  const pref = await ensurePreference(w.lifecycle.service as never, "subscriber@example.com")
  await w.lifecycle.service.updateEmailPreferences({ id: pref.id, marketing: "confirmed" })
  const eligible = deferred()
  const resume = deferred()
  const list = w.lifecycle.service.listEmailPreferences.bind(w.lifecycle.service)
  let emailReads = 0
  jest.spyOn(w.lifecycle.service, "listEmailPreferences").mockImplementation(async (filters, options) => {
    if (filters?.email && ++emailReads === 2) {
      eligible.resolve()
      await resume.promise
    }
    return list(filters, options)
  })
  const order: string[] = []
  const create = w.module.createNotifications.getMockImplementation()!
  w.module.createNotifications.mockImplementation(async (input) => {
    order.push("dispatch")
    return create(input)
  })
  const sending = w.send()
  await eligible.promise
  // Store POST middleware and module writers use this same shared boundary.
  const unsubscribing = withDataWriteLock(w.container as never, async () => {
    await unsubscribePreference(w.container, pref.id)
    order.push("unsubscribe")
  })
  await new Promise<void>((done) => setImmediate(done))
  resume.resolve()
  await Promise.all([sending, unsubscribing])
  expect(order).toEqual(["dispatch", "unsubscribe"])
  expect(await w.send()).toEqual({ status: "skipped", reason: "suppressed" })
  expect(w.delivered).toHaveLength(1)
})

it("rereads consent and suppression after a preceding unsubscribe releases the shared boundary", async () => {
  const w = world()
  const pref = await ensurePreference(w.lifecycle.service as never, "subscriber@example.com")
  await w.lifecycle.service.updateEmailPreferences({ id: pref.id, marketing: "confirmed" })
  const entered = deferred()
  const resume = deferred()
  const unsubscribing = withDataWriteLock(w.container as never, async () => {
    entered.resolve()
    await resume.promise
    await unsubscribePreference(w.container, pref.id)
  })
  await entered.promise
  const sending = w.send()
  await new Promise<void>((done) => setImmediate(done))
  resume.resolve()
  await unsubscribing
  expect(await sending).toEqual({ status: "skipped", reason: "suppressed" })
  expect(w.delivered).toHaveLength(0)
})

it("rereads revoked consent without a suppression row after a preference update releases the shared boundary", async () => {
  const w = world()
  const pref = await ensurePreference(w.lifecycle.service as never, "subscriber@example.com")
  await w.lifecycle.service.updateEmailPreferences({ id: pref.id, marketing: "confirmed" })
  const entered = deferred()
  const resume = deferred()
  const revoking = withDataWriteLock(w.container as never, async () => {
    entered.resolve()
    await resume.promise
    await w.lifecycle.service.updateEmailPreferences({ id: pref.id, marketing: "none" })
  })
  await entered.promise
  const sending = w.send()
  await new Promise<void>((done) => setImmediate(done))
  resume.resolve()
  await revoking
  expect(await sending).toEqual({ status: "skipped", reason: "no_marketing_consent" })
  expect(w.lifecycle.suppressions.size).toBe(0)
  expect(w.delivered).toHaveLength(0)
})
