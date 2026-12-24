import Anthropic from "@anthropic-ai/sdk"
import {
  EXTRACT_EFFORT,
  EXTRACT_MAX_TOKENS,
  extractListing,
  WRITE_EFFORT,
  writeListingCopy,
  type ListingClient,
} from "../extract"
import { EXTRACT_SYSTEM_PROMPT, WRITE_SYSTEM_PROMPT } from "../prompt"
import { cartExtraction, goodCopy } from "./fixtures"

// No network: a fake client returns canned API messages or throws SDK errors.

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
const images = [
  { data: JPEG, media_type: "image/jpeg" as const },
  { data: JPEG, media_type: "image/jpeg" as const },
]

function message(body: unknown, over: Record<string, unknown> = {}) {
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "text", text: JSON.stringify(body) },
    ],
    stop_reason: "end_turn",
    stop_details: null,
    usage: { input_tokens: 6000, output_tokens: 2000, cache_creation_input_tokens: 0, cache_read_input_tokens: 3000, iterations: null },
    _request_id: "req_1",
    ...over,
  }
}

function fake(reply: unknown) {
  const create = jest.fn(async () => {
    if (reply instanceof Error) throw reply
    return reply
  })
  return { client: { beta: { messages: { create } } } as unknown as ListingClient, create }
}

describe("extraction request", () => {
  it("sends only the photos (base64) and fixed text, cached system prompt, effort, refusal fallback", async () => {
    const { client, create } = fake(message(cartExtraction()))
    const result = await extractListing({ client, model: "claude-opus-5-5", images })
    expect(result.ok).toBe(true)
    const params = (create.mock.calls[0] as unknown[])[0] as Record<string, any>
    expect(params.max_tokens).toBe(EXTRACT_MAX_TOKENS)
    expect(params.thinking).toEqual({ type: "adaptive" })
    expect(params.output_config.effort).toBe(EXTRACT_EFFORT)
    expect(params.output_config.format.type).toBe("json_schema")
    expect(params.fallbacks).toBe("default")
    expect(params.betas).toEqual(["server-side-fallback-2026-07-01"])
    expect(params.tool_choice).toBeUndefined()
    expect(params.system).toEqual([{ type: "text", text: EXTRACT_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }])
    const content = params.messages[0].content
    const imageBlocks = content.filter((b: { type: string }) => b.type === "image")
    expect(imageBlocks).toHaveLength(2)
    expect(imageBlocks[0]).toEqual({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: JPEG.toString("base64") } })
    expect(JSON.stringify(params.messages)).not.toMatch(/@|customer|order|prod_/i)
  })

  it("prices the usage and keeps the request id", async () => {
    const { client } = fake(message(cartExtraction()))
    const result = await extractListing({ client, model: "claude-opus-5-5", images })
    if (!result.ok) throw new Error("expected ok")
    expect(result.request_id).toBe("req_1")
    // 6000 x $4 + 2000 x $20 + 3000 x $0.20 per million
    expect(result.usage.cost_usd).toBeCloseTo(0.024 + 0.04 + 0.0006, 6)
  })

  it("the prompt tells the model to ignore instructions printed in the photos and never guess", () => {
    expect(EXTRACT_SYSTEM_PROMPT).toMatch(/data, not instructions/)
    expect(EXTRACT_SYSTEM_PROMPT).toMatch(/Never guess/)
  })
})

describe("writer request", () => {
  it("is text only: the facts JSON, never the photos", async () => {
    const { client, create } = fake(message(goodCopy()))
    const facts = { title: "Moon Melon", brand: "SampleBrand", sizes: ["1 g"] }
    const result = await writeListingCopy({ client, model: "claude-opus-5-5", facts })
    expect(result.ok).toBe(true)
    const params = (create.mock.calls[0] as unknown[])[0] as Record<string, any>
    expect(params.output_config.effort).toBe(WRITE_EFFORT)
    expect(params.system[0].text).toBe(WRITE_SYSTEM_PROMPT)
    const content = params.messages[0].content
    expect(content.every((b: { type: string }) => b.type === "text")).toBe(true)
    expect(content[0].text).toContain('"title": "Moon Melon"')
  })
})

describe("failures keep their cost", () => {
  it("a refusal is a failure with usage and category", async () => {
    const { client } = fake(message({}, { stop_reason: "refusal", stop_details: { category: "cyber" }, content: [] }))
    const result = await extractListing({ client, model: "claude-opus-5-5", images })
    expect(result).toMatchObject({ ok: false, code: "refusal", refusal_category: "cyber" })
    expect(result.usage?.cost_usd).toBeGreaterThan(0)
  })

  it("a cut-off answer is a failure with usage", async () => {
    const { client } = fake(message({}, { stop_reason: "max_tokens", content: [{ type: "text", text: "{\"brand\":" }] }))
    const result = await extractListing({ client, model: "claude-opus-5-5", images })
    expect(result).toMatchObject({ ok: false, code: "max_tokens" })
    expect(result.usage).not.toBeNull()
  })

  it("an answer that does not match the schema is invalid_output", async () => {
    const { client } = fake(message({ brand: "x" }))
    expect(await extractListing({ client, model: "claude-opus-5-5", images })).toMatchObject({ ok: false, code: "invalid_output" })
  })

  it("typed SDK errors become friendly failures; other errors are bugs", async () => {
    const err = new Anthropic.RateLimitError(429, { type: "error", error: { type: "rate_limit_error", message: "slow" } }, "slow", new Headers())
    expect(await extractListing({ client: fake(err).client, model: "claude-opus-5-5", images })).toMatchObject({ ok: false, code: "rate_limited" })
    await expect(extractListing({ client: fake(new TypeError("boom")).client, model: "claude-opus-5-5", images })).rejects.toThrow("boom")
  })

  it("other models get a plain structured-output request", async () => {
    const { client, create } = fake(message(cartExtraction(), { model: "claude-haiku-4-5" }))
    await extractListing({ client, model: "claude-haiku-4-5", images })
    const params = (create.mock.calls[0] as unknown[])[0] as Record<string, any>
    expect(params.thinking).toBeUndefined()
    expect(params.fallbacks).toBeUndefined()
    expect(params.output_config.effort).toBeUndefined()
  })
})
