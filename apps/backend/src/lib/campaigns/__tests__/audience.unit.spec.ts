import { fakeLifecycleService } from "../../email/__tests__/lifecycle-fakes"
import { suppressionHash } from "../../email/suppression-hash"
import { audiencePage, collectAudience, consentIndex, countAudience } from "../audience"

type Seed = { email: string; marketing?: "none" | "pending" | "confirmed"; customer_id?: string | null }

function world(seeds: Seed[], suppressed: string[] = []) {
  const lifecycle = fakeLifecycleService()
  const svc = lifecycle.service as any
  const create = async () => {
    for (const s of seeds) {
      await svc.createEmailPreferences({ email: s.email, marketing: s.marketing ?? "confirmed", customer_id: s.customer_id ?? null })
    }
    for (const email of suppressed) {
      await svc.createEmailSuppressions({ email, reason: "unsubscribed" })
    }
  }
  return { svc, create }
}

describe("campaign audience: confirmed marketing consent and not suppressed", () => {
  it("counts only confirmed, unsuppressed addresses", async () => {
    const w = world(
      [
        { email: "a@example.test" },
        { email: "b@example.test", marketing: "pending" },
        { email: "c@example.test", marketing: "none" },
        { email: "d@example.test" },
        { email: "e@example.test" },
      ],
      ["d@example.test", suppressionHash("e@example.test")]
    )
    await w.create()
    expect(await countAudience(w.svc)).toBe(1)
    const all = await collectAudience(w.svc)
    expect(all.map((m) => m.email)).toEqual(["a@example.test"])
  })

  it("pages through a large list without skipping or repeating anyone, and the cursor ends", async () => {
    const seeds = Array.from({ length: 450 }, (_, i) => ({ email: `p${String(i).padStart(3, "0")}@example.test` }))
    const w = world(seeds, ["p010@example.test", "p300@example.test"])
    await w.create()
    const seen: string[] = []
    let cursor: string | null = null
    let guard = 0
    do {
      const page: Awaited<ReturnType<typeof audiencePage>> = await audiencePage(w.svc, { after: cursor, limit: 100 })
      expect(page.members.length).toBeLessThanOrEqual(100)
      seen.push(...page.members.map((m) => m.email))
      cursor = page.next_cursor
    } while (cursor && ++guard < 20)
    expect(seen).toHaveLength(448)
    expect(new Set(seen).size).toBe(448)
    expect(seen).not.toContain("p010@example.test")
    expect(await countAudience(w.svc)).toBe(448)
  })

  it("carries the customer id and never a preference that lost consent", async () => {
    const w = world([{ email: "a@example.test", customer_id: "cus_1" }, { email: "b@example.test", marketing: "none" }])
    await w.create()
    expect(await collectAudience(w.svc)).toEqual([expect.objectContaining({ email: "a@example.test", customer_id: "cus_1" })])
  })
})

describe("consent lookup for the customer export", () => {
  it("answers none for an unknown address and reads suppression by plain address or hash", async () => {
    const w = world(
      [{ email: "a@example.test" }, { email: "b@example.test", marketing: "pending" }, { email: "c@example.test" }],
      ["c@example.test"]
    )
    await w.create()
    const lookup = await consentIndex(w.svc)
    expect(lookup("a@example.test")).toEqual({ marketing: "confirmed", suppressed: false })
    expect(lookup("B@Example.test")).toEqual({ marketing: "pending", suppressed: false })
    expect(lookup("c@example.test")).toEqual({ marketing: "confirmed", suppressed: true })
    expect(lookup("nobody@example.test")).toEqual({ marketing: "none", suppressed: false })
    expect(lookup(null)).toEqual({ marketing: "none", suppressed: false })
  })
  it("treats an erased (hashed) suppression as suppressed even with no preference row", async () => {
    const w = world([], [suppressionHash("gone@example.test")])
    await w.create()
    expect((await consentIndex(w.svc))("gone@example.test").suppressed).toBe(true)
  })
})
