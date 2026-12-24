import Anthropic from "@anthropic-ai/sdk"
import { COA_EFFORT, COA_MAX_TOKENS, extractCoa, FALLBACK_BETA, mayHaveBeenBilled, type ExtractClient } from "../extract"
import { costOf } from "../pricing"
import { COA_SYSTEM_PROMPT } from "../prompt"
import { flowerOutput } from "./fixtures"

// No network: every test drives a fake client whose `beta.messages.create`
// returns a canned API message (or throws an SDK error).

const PDF = Buffer.from("%PDF-1.7\n1 0 obj << /Type /Page >> endobj\n%%EOF")
const file = { data: PDF, media_type: "application/pdf" as const, kind: "pdf" as const }

type FakeMessage = Record<string, unknown>

function message(overrides: FakeMessage = {}): FakeMessage {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "text", text: JSON.stringify(flowerOutput()) },
    ],
    stop_reason: "end_turn",
    stop_details: null,
    stop_sequence: null,
    usage: {
      input_tokens: 9000,
      output_tokens: 6000,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 2500,
      iterations: null,
    },
    _request_id: "req_test_1",
    ...overrides,
  }
}

function fakeClient(reply: FakeMessage | Error) {
  const create = jest.fn(async (_params: unknown, _options?: unknown) => {
    if (reply instanceof Error) {
      throw reply
    }
    return reply
  })
  return { client: { beta: { messages: { create } } } as unknown as ExtractClient, create }
}

describe("extractCoa request", () => {
  it("sends only the COA file with the cached system prompt, medium effort, adaptive thinking and the refusal fallback", async () => {
    const { client, create } = fakeClient(message())
    await extractCoa({ client, model: "claude-opus-5-5", file })
    const params = create.mock.calls[0][0] as unknown as Record<string, any>
    expect(params.model).toBe("claude-opus-5-5")
    expect(params.max_tokens).toBe(COA_MAX_TOKENS)
    expect(params.thinking).toEqual({ type: "adaptive" })
    expect(params.output_config.effort).toBe(COA_EFFORT)
    expect(params.output_config.format.type).toBe("json_schema")
    expect(params.betas).toEqual([FALLBACK_BETA])
    expect(params.betas).toEqual(["server-side-fallback-2026-07-01"])
    expect(params.fallbacks).toBe("default")
    expect(params.tool_choice).toBeUndefined()
    expect(params.system).toEqual([{ type: "text", text: COA_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }])
    const content = params.messages[0].content
    expect(content[0]).toEqual({
      type: "document",
      source: { type: "base64", media_type: "application/pdf", data: PDF.toString("base64") },
    })
    expect(params.messages).toHaveLength(1)
    // Nothing but the file and fixed text.
    expect(JSON.stringify(params.messages)).not.toMatch(/prod_|@|customer/i)
  })

  it("sends an image as an image block", async () => {
    const { client, create } = fakeClient(message())
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
    await extractCoa({ client, model: "claude-opus-5-5", file: { data: png, media_type: "image/png", kind: "image" } })
    const block = (create.mock.calls[0][0] as unknown as Record<string, any>).messages[0].content[0]
    expect(block).toMatchObject({ type: "image", source: { type: "base64", media_type: "image/png" } })
  })

  it("leaves out thinking, effort and fallbacks for a model outside the documented set", async () => {
    const { client, create } = fakeClient(message({ model: "claude-haiku-4-5" }))
    await extractCoa({ client, model: "claude-haiku-4-5", file })
    const params = create.mock.calls[0][0] as unknown as Record<string, any>
    expect(params.thinking).toBeUndefined()
    expect(params.fallbacks).toBeUndefined()
    expect(params.betas).toBeUndefined()
    expect(params.output_config.effort).toBeUndefined()
    expect(params.output_config.format.type).toBe("json_schema")
  })
})

describe("extractCoa responses", () => {
  it("parses the structured answer and prices the usage", async () => {
    const { client } = fakeClient(message())
    const result = await extractCoa({ client, model: "claude-opus-5-5", file })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.output.potency.total_thc.measurements[0].value_as_printed).toBe("24.62")
    expect(result.request_id).toBe("req_test_1")
    expect(result.fallback_used).toBe(false)
    // 9000 x $4 + 6000 x $20 + 2500 x $0.20 per million
    expect(result.usage.cost_usd).toBeCloseTo(0.0365 + 0.12, 6)
    expect(result.usage.input_tokens).toBe(9000)
  })

  it("sums usage over every attempt at each model's price after a refusal fallback", async () => {
    const { client } = fakeClient(
      message({
        model: "claude-opus-5",
        content: [
          { type: "fallback", from: { model: "claude-opus-5-5" }, to: { model: "claude-opus-5" } },
          { type: "text", text: JSON.stringify(flowerOutput()) },
        ],
        usage: {
          input_tokens: 9000,
          output_tokens: 5000,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          iterations: [
            { type: "message", model: "claude-opus-5-5", input_tokens: 9000, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
            { type: "fallback_message", model: "claude-opus-5", input_tokens: 9000, output_tokens: 5000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
          ],
        },
      })
    )
    const result = await extractCoa({ client, model: "claude-opus-5-5", file })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.fallback_used).toBe(true)
    expect(result.served_model).toBe("claude-opus-5")
    expect(result.usage.input_tokens).toBe(18000)
    const expected =
      costOf({ model: "claude-opus-5-5", input_tokens: 9000, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }) +
      costOf({ model: "claude-opus-5", input_tokens: 9000, output_tokens: 5000, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 })
    expect(result.usage.cost_usd).toBeCloseTo(expected, 6)
  })

  it("handles a refusal before reading content, and keeps the usage for the budget", async () => {
    const { client } = fakeClient(
      message({ content: [], stop_reason: "refusal", stop_details: { type: "refusal", category: "bio", explanation: null } })
    )
    const result = await extractCoa({ client, model: "claude-opus-5-5", file })
    expect(result).toMatchObject({ ok: false, code: "refusal", refusal_category: "bio", stop_reason: "refusal" })
    expect(result.usage?.cost_usd).toBeGreaterThan(0)
  })

  it("refuses to use output cut off by max_tokens", async () => {
    const truncated = JSON.stringify(flowerOutput()).slice(0, 400)
    const { client } = fakeClient(message({ stop_reason: "max_tokens", content: [{ type: "text", text: truncated }] }))
    const result = await extractCoa({ client, model: "claude-opus-5-5", file })
    expect(result).toMatchObject({ ok: false, code: "max_tokens" })
    expect(result.usage?.output_tokens).toBe(6000)
  })

  it("reports an answer that does not match the schema", async () => {
    const { client } = fakeClient(message({ content: [{ type: "text", text: JSON.stringify({ hello: "world" }) }] }))
    expect(await extractCoa({ client, model: "claude-opus-5-5", file })).toMatchObject({ ok: false, code: "invalid_output" })
  })

  it("reports a message with no text block", async () => {
    const { client } = fakeClient(message({ content: [{ type: "thinking", thinking: "", signature: "s" }] }))
    expect(await extractCoa({ client, model: "claude-opus-5-5", file })).toMatchObject({ ok: false, code: "invalid_output" })
  })
})

describe("extractCoa errors (typed SDK errors only)", () => {
  const headers = new Headers()
  it.each([
    [new Anthropic.RateLimitError(429, { type: "error" }, "rate limited", headers), "rate_limited"],
    [new Anthropic.AuthenticationError(401, { type: "error" }, "bad key", headers), "auth"],
    [new Anthropic.BadRequestError(400, { type: "error" }, "bad pdf", headers), "bad_request"],
    [new Anthropic.InternalServerError(529, { type: "error" }, "overloaded", headers), "overloaded"],
    [new Anthropic.APIConnectionError({ message: "offline" }), "connection"],
    [new Anthropic.APIConnectionTimeoutError(), "timeout"],
    // The call's hard deadline (aiRequestOptions) aborts the request.
    [new Anthropic.APIUserAbortError(), "timeout"],
  ])("maps %p", async (error, code) => {
    const { client } = fakeClient(error as Error)
    const result = await extractCoa({ client, model: "claude-opus-5-5", file })
    expect(result).toMatchObject({ ok: false, code, usage: null })
  })

  it("treats a timeout or dropped connection as possibly billed, other errors as not", () => {
    expect(mayHaveBeenBilled("timeout")).toBe(true)
    expect(mayHaveBeenBilled("connection")).toBe(true)
    expect(mayHaveBeenBilled("rate_limited")).toBe(false)
    expect(mayHaveBeenBilled("bad_request")).toBe(false)
  })

  it("rethrows anything that is not an SDK error", async () => {
    const { client } = fakeClient(new TypeError("bug"))
    await expect(extractCoa({ client, model: "claude-opus-5-5", file })).rejects.toThrow("bug")
  })
})
