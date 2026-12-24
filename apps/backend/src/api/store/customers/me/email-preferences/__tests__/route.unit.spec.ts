import { fakeContainer } from "../../../../../../lib/email/__tests__/fakes"
import { fakeLifecycleService } from "../../../../../../lib/email/__tests__/lifecycle-fakes"
import { GET, POST } from "../route"

const SECRET = "unit-test-secret-0123456789"
beforeAll(() => {
  process.env.EMAIL_TOKEN_SECRET = SECRET
  process.env.EMAIL_PROVIDER = "local"
})
afterAll(() => {
  delete process.env.EMAIL_TOKEN_SECRET
  delete process.env.EMAIL_PROVIDER
})

function setup(customer: Record<string, unknown> | null = { id: "cus_1", email: "Member@Example.test", first_name: "Sam", has_account: true }) {
  const lifecycle = fakeLifecycleService()
  const query = { graph: async ({ filters }: any) => ({ data: customer && filters.id === (customer as any).id ? [customer] : [] }) }
  const w = fakeContainer({}, undefined, { emailLifecycle: lifecycle.service, query })
  return { ...w, lifecycle }
}

const run = async (handler: any, req: Record<string, unknown>) => {
  const out: { status: number; json: any } = { status: 200, json: undefined }
  const res = { setHeader: () => undefined, status: (c: number) => ((out.status = c), res), json: (b: unknown) => (out.json = b) }
  await handler(req, res)
  return out
}

describe("/store/customers/me/email-preferences", () => {
  it("needs a signed-in customer", async () => {
    const w = setup()
    await expect(run(GET, { scope: w.container, auth_context: {} })).rejects.toThrow(/authentication/i)
    await expect(run(POST, { scope: w.container, auth_context: {}, body: { marketing: true } })).rejects.toThrow(/authentication/i)
  })

  it("reads defaults for a customer who never touched them", async () => {
    const w = setup()
    const out = await run(GET, { scope: w.container, auth_context: { actor_id: "cus_1" } })
    expect(out.json.preferences).toEqual({ transactional: true, marketing: "none", cart_reminders: true, stock_alerts: true, reorder_reminders: true, unsubscribed: false })
  })

  it("takes the address from the customer record, never from the body, and refuses unknown fields", async () => {
    const w = setup()
    await expect(
      run(POST, { scope: w.container, auth_context: { actor_id: "cus_1" }, body: { marketing: true, email: "victim@example.test" } })
    ).rejects.toThrow()
    expect(w.delivered).toHaveLength(0)

    const out = await run(POST, { scope: w.container, auth_context: { actor_id: "cus_1" }, body: { marketing: true } })
    expect(out.json.preferences.marketing).toBe("pending")
    expect(out.json.confirmation).toBe("sent")
    expect(w.delivered).toHaveLength(1)
    expect(w.delivered[0].to).toBe("member@example.test")
    expect([...w.lifecycle.prefs.values()].map((p) => p.email)).toEqual(["member@example.test"])
    // the customer's own metadata is not involved: the row is in the module table
    expect([...w.lifecycle.prefs.values()][0]).toMatchObject({ customer_id: "cus_1", marketing: "pending", source: "account" })
  })

  it("marketing off and reminders off are immediate and send no email", async () => {
    const w = setup()
    await run(POST, { scope: w.container, auth_context: { actor_id: "cus_1" }, body: { marketing: true } })
    const out = await run(POST, { scope: w.container, auth_context: { actor_id: "cus_1" }, body: { marketing: false, cart_reminders: false } })
    expect(out.json.preferences).toMatchObject({ marketing: "none", cart_reminders: false })
    expect(out.json.confirmation).toBeNull()
    expect(w.delivered).toHaveLength(1)
  })

  it("a guest record (no account) cannot use it", async () => {
    const w = setup({ id: "cus_1", email: "guest@example.test", first_name: null, has_account: false })
    await expect(run(GET, { scope: w.container, auth_context: { actor_id: "cus_1" } })).rejects.toThrow(/not found/i)
  })

  it("after an unsubscribe, turning reminders back on goes through the confirmation email", async () => {
    const w = setup()
    await run(POST, { scope: w.container, auth_context: { actor_id: "cus_1" }, body: { cart_reminders: false } })
    const pref = [...w.lifecycle.prefs.values()][0]
    await (w.lifecycle.service as any).createEmailSuppressions({ email: pref.email, reason: "unsubscribed" })
    const out = await run(POST, { scope: w.container, auth_context: { actor_id: "cus_1" }, body: { cart_reminders: true } })
    expect(out.json.preferences.unsubscribed).toBe(true)
    expect(out.json.confirmation).toBe("sent")
    expect(w.delivered[0].template).toBe("marketing-confirm")
  })
})
