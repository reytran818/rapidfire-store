import { withMailLock } from "../../data-requests/writer-guard"
import { sendMarketingEmail } from "../marketing"
import { ensurePreference, setCartReminders, setPreferenceSwitch, turnMarketingOff, unsubscribePreference } from "../preferences"
import { config, fakeContainer } from "./fakes"
import { fakeLifecycleService } from "./lifecycle-fakes"

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

function world() {
  const lifecycle = fakeLifecycleService()
  const tails = new Map<string, Promise<void>>()
  const locking = {
    execute: async (key: string, job: () => Promise<unknown>) => {
      const before = tails.get(key)
      const released = deferred()
      tails.set(key, released.promise)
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

const customer = { email: "subscriber@example.com", customerId: "cus_example" }
it.each<[string, (w: ReturnType<typeof world>, id: string) => Promise<unknown>, string]>([
  ["the unsubscribe link", (w, id) => unsubscribePreference(w.container, id), "suppressed"],
  ["News and offers off", (w) => turnMarketingOff(w.container, customer), "no_marketing_consent"],
  ["cart reminders off", (w) => setCartReminders(w.container, { ...customer, enabled: false }), ""],
  ["stock notices off", (w) => setPreferenceSwitch(w.container, { ...customer, field: "stock_alerts", enabled: false }), ""],
])("keeps %s from completing between successful eligibility and dispatch", async (_name, change, after) => {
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
  const changing = change(w, pref.id).then(() => order.push("change"))
  await new Promise<void>((done) => setImmediate(done))
  resume.resolve()
  await Promise.all([sending, changing])
  expect(order).toEqual(["dispatch", "change"])
  if (after) expect(await w.send()).toEqual({ status: "skipped", reason: after })
  expect(w.delivered).toHaveLength(1)
})

it("rereads consent and suppression after a preceding unsubscribe releases the address", async () => {
  const w = world()
  const pref = await ensurePreference(w.lifecycle.service as never, "subscriber@example.com")
  await w.lifecycle.service.updateEmailPreferences({ id: pref.id, marketing: "confirmed" })
  const entered = deferred()
  const resume = deferred()
  const unsubscribing = withMailLock(w.container as never, "Subscriber@example.com ", async () => {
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

it("rereads revoked consent without a suppression row after a preference update releases the address", async () => {
  const w = world()
  const pref = await ensurePreference(w.lifecycle.service as never, "subscriber@example.com")
  await w.lifecycle.service.updateEmailPreferences({ id: pref.id, marketing: "confirmed" })
  const entered = deferred()
  const resume = deferred()
  const revoking = withMailLock(w.container as never, "Subscriber@example.com ", async () => {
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
