import { aiModel, AI_CALL_POLICY } from "../../client"
import { suggestFeelings } from "../suggest"
import { normaliseFeelings, feelingsProvenance, feelingsInput } from "../normalise"
import { ALLOWED_FEELINGS } from "../schema"
import { matchRoute } from "../../../staff/route-policy"
import { PUBLIC_STRAIN_PROFILE_FIELDS } from "../../../strain-profile-fields"

const facts = { title: "Example flower", strain_type: "hybrid" as const, brand: null, category: null, lineage: null, subcategory: null }
const clientFor = (terms: string[], stop_reason = "end_turn") => ({ beta: { messages: { create: jest.fn().mockResolvedValue({
  id: "msg_test", model: "claude-opus-5-5", stop_reason,
  content: [{ type: "text", text: JSON.stringify({ terms }) }],
  usage: { input_tokens: 100, output_tokens: 20 },
}) } } })

describe("feelings suggestions", () => {
  it("keeps only exact vocabulary, removes duplicates and caps at five", () => {
    expect(normaliseFeelings(["relaxed", "unknown", "happy", "relaxed", "calm", "creative", "focused", "social"]).terms)
      .toEqual(["relaxed", "happy", "calm", "creative", "focused"])
    expect(normaliseFeelings(["happy"]).terms).toEqual([])
    expect(ALLOWED_FEELINGS).not.toContain("aroused")
  })
  it.each(["pain", "anxiety", "insomnia", "stress", "depression", "nausea", "appetite", "aroused"])("refuses an answer containing %s", async (term) => {
    const result = await suggestFeelings({ client: clientFor(["relaxed", "happy", term]) as never, model: "claude-opus-5-5", facts })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.code).toBe("invalid_output")
  })
  it("never calls the model from a name alone", async () => {
    const client = clientFor(["happy", "relaxed"])
    const result = await suggestFeelings({ client: client as never, model: "claude-opus-5-5", facts: { ...facts, strain_type: null } })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.message).toMatch(/strain type or known lineage/)
    expect(client.beta.messages.create).not.toHaveBeenCalled()
  })
  it("can suggest from known lineage when strain type is absent", async () => {
    const client = clientFor(["happy", "relaxed"])
    const result = await suggestFeelings({ client: client as never, model: "claude-opus-5-5", facts: { ...facts, strain_type: null, lineage: "Example A x Example B" } })
    expect(result.ok).toBe(true)
    expect(client.beta.messages.create).toHaveBeenCalledTimes(1)
  })
  it("sends only the six allowed inputs with low effort, cache and bounded call policy", async () => {
    const client = clientFor(["happy", "relaxed"])
    const result = await suggestFeelings({ client: client as never, model: "claude-opus-5-5", facts: { ...facts, potency: 99 } as never })
    expect(result.ok).toBe(true)
    const [request, options] = client.beta.messages.create.mock.calls[0]
    expect(request.output_config.effort).toBe("low")
    expect(request.system[0].cache_control).toEqual({ type: "ephemeral" })
    expect(request.messages[0].content[0].text).not.toContain("potency")
    expect(options.maxRetries).toBe(1)
    expect(AI_CALL_POLICY.feelings.deadline_ms).toBeLessThan(100000)
    expect(aiModel("feelings", { AI_MODEL_LISTING: "listing-model" })).toBe("listing-model")
  })
  it.each(["refusal", "max_tokens", "tool_use"])("rejects %s", async (stop) => {
    expect((await suggestFeelings({ client: clientFor(["happy", "relaxed"], stop) as never, model: "claude-opus-5-5", facts })).ok).toBe(false)
  })
  it("strips unapproved input properties", () => {
    expect(Object.keys(feelingsInput({ ...facts, photos: [], customer: {} } as never))).toEqual(Object.keys(facts))
  })
  it("switches edited suggestions to staff and clears the model and timestamp", () => {
    const suggestion = { terms: ["happy", "relaxed"], model: "test-model", suggested_at: "2026-10-15T00:00:00.000Z" }
    expect(feelingsProvenance(["happy", "relaxed"], suggestion).effects_source).toBe("ai_suggested")
    expect(feelingsProvenance(["happy", "creative"], suggestion)).toEqual({ effects_source: "staff", effects_suggested_at: null, effects_model: null })
  })
  it("requires catalogue edit for both suggestion routes", () => {
    expect(matchRoute("POST", "/admin/lab-data/products/prod_test/feelings/suggest")?.permission).toBe("catalog.edit")
    expect(matchRoute("POST", "/admin/listing-assistant/generations/lgen_test/feelings/suggest")?.permission).toBe("catalog.edit")
  })
  it("publishes only the source alongside feelings", () => {
    expect(PUBLIC_STRAIN_PROFILE_FIELDS).toContain("effects_source")
    expect(PUBLIC_STRAIN_PROFILE_FIELDS).not.toContain("effects_model")
    expect(PUBLIC_STRAIN_PROFILE_FIELDS).not.toContain("effects_suggested_at")
  })
})
