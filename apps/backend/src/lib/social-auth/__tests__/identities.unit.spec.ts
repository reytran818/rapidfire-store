import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { completeSocialSignIn, escapeLike, isSocialAuthIdentity, unlinkProvider } from "../identities"

type Row = { id: string; app_metadata: Record<string, unknown>; provider_identities: Array<Record<string, unknown>> }

const social = (id: string, provider: string, customerId: string): Row => ({
  id,
  app_metadata: { customer_id: customerId },
  provider_identities: [{ id: `pi_${id}`, provider, entity_id: `sub_${id}`, user_metadata: { email: "a@example.com" } }],
})

function makeContainer(rows: Row[], opts: { serialize: boolean }) {
  const customer = { id: "cus_1", email: "a@example.com", first_name: "A", metadata: {}, loyalty_account: null }
  const queries: Array<Record<string, unknown>> = []
  let chain: Promise<unknown> = Promise.resolve()
  const deleted: string[] = []
  const services: Record<string, unknown> = {
    [ContainerRegistrationKeys.QUERY]: {
      graph: async (args: Record<string, unknown>) => {
        queries.push(args)
        await new Promise((r) => setTimeout(r, 5)) // widen the check-then-delete window
        return { data: [customer] }
      },
    },
    emailLifecycle: { listEmailSuppressions: async () => [] },
    [Modules.AUTH]: {
      listAuthIdentities: async () => {
        const snapshot = rows.filter((r) => !deleted.includes(r.id))
        await new Promise((r) => setTimeout(r, 5))
        return snapshot
      },
      deleteAuthIdentities: async (ids: string[]) => void deleted.push(...ids),
      retrieveAuthIdentity: async (id: string) => rows.find((r) => r.id === id),
      updateAuthIdentities: async () => undefined,
    },
    [Modules.LOCKING]: {
      execute: (_key: string, job: () => Promise<unknown>) => {
        if (!opts.serialize) return job()
        const next = chain.then(job, job)
        chain = next.catch(() => undefined)
        return next
      },
    },
  }
  return { container: { resolve: (k: string) => services[k] }, deleted, queries }
}

describe("unlinkProvider concurrency", () => {
  it("two simultaneous unlinks never remove the last sign-in method", async () => {
    const rows = [social("g1", "google", "cus_1"), social("a1", "apple", "cus_1")]
    const { container, deleted } = makeContainer(rows, { serialize: true })
    const results = await Promise.allSettled([
      unlinkProvider(container, "cus_1", "google"),
      unlinkProvider(container, "cus_1", "apple"),
    ])
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1)
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1)
    expect(deleted).toHaveLength(1)
  })

  it("(control) without the lock the same race removes both", async () => {
    const rows = [social("g1", "google", "cus_1"), social("a1", "apple", "cus_1")]
    const { container, deleted } = makeContainer(rows, { serialize: false })
    await Promise.allSettled([unlinkProvider(container, "cus_1", "google"), unlinkProvider(container, "cus_1", "apple")])
    expect(deleted).toHaveLength(2)
  })
})

describe("email lookup", () => {
  it("escapes LIKE wildcards and the escape character", () => {
    expect(escapeLike("a_b%c\\d@x.com")).toBe("a\\_b\\%c\\\\d@x.com")
    expect(escapeLike("plain@x.com")).toBe("plain@x.com")
  })

  it("queries with the escaped literal and no row limit", async () => {
    const identity: Row = {
      id: "g9",
      app_metadata: {},
      provider_identities: [{ id: "pi", provider: "google", entity_id: "s", user_metadata: { email: "A_b%@Example.com" } }],
    }
    const { container, queries } = makeContainer([identity], { serialize: false })
    // no match -> it tries to create a customer, which the fake container cannot do; only the lookup matters here
    await completeSocialSignIn(container, "g9").catch(() => undefined)
    const q = queries.find((x) => x.entity === "customer" && (x.filters as { has_account?: boolean }).has_account)!
    expect((q.filters as { email: { $ilike: string } }).email.$ilike).toBe("a\\_b\\%@example.com")
    expect((q.pagination as { take: unknown }).take).toBeNull()
  })
})

describe("isSocialAuthIdentity", () => {
  it("is true for a social token provider or identity, false for emailpass", async () => {
    const rows = [social("g1", "google", "c"), { id: "e1", app_metadata: {}, provider_identities: [{ provider: "emailpass" }] }]
    const { container } = makeContainer(rows, { serialize: false })
    expect(await isSocialAuthIdentity(container, "x", "google")).toBe(true)
    expect(await isSocialAuthIdentity(container, "g1", "emailpass")).toBe(true)
    expect(await isSocialAuthIdentity(container, "e1", "emailpass")).toBe(false)
    expect(await isSocialAuthIdentity(container, undefined, undefined)).toBe(false)
  })
})

describe("erased social identities", () => {
  it.each(["", "cus_one"])("F7: sign-in never creates or links an account for a suppressed email (customer %s)", async (customerId) => {
    const row = social("social_erased", "google", customerId)
    const { container } = makeContainer([row], { serialize: false })
    const resolve = container.resolve
    const guarded = { resolve: (key: string) => key === "emailLifecycle" ? { listEmailSuppressions: async () => [{ id: "supp_one" }] } : resolve(key) }
    await expect(completeSocialSignIn(guarded, row.id)).resolves.toEqual({ status: "rejected" })
  })
})
