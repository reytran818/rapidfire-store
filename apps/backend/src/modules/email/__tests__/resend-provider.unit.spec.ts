import { ResendNotificationProviderService, RESEND_API_URL } from "../service"

const options = { api_key: "re_test_key", from: "Rapid Fire <orders@example.test>", retry_delay_ms: 1 }

function provider(extra: Record<string, unknown> = {}) {
  return new ResendNotificationProviderService({ logger: undefined }, { ...options, ...extra })
}

const notification = {
  to: "customer@example.test",
  channel: "email",
  template: "order-confirmation",
  content: { subject: "Order #1 confirmed", html: "<p>hi</p>", text: "hi" },
  idempotency_key: "order-confirmation:order_1",
} as never

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response
}

describe("Resend provider (mocked fetch, never a real send)", () => {
  const realFetch = global.fetch
  let fetchMock: jest.Mock

  beforeEach(() => {
    fetchMock = jest.fn()
    global.fetch = fetchMock as never
  })
  afterEach(() => {
    global.fetch = realFetch
  })

  it("POSTs the documented request shape", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { id: "49a3999c" }))
    const result = await provider({ reply_to: "help@example.test" }).send(notification)

    expect(result).toEqual({ id: "49a3999c" })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(RESEND_API_URL)
    expect(init.method).toBe("POST")
    expect(init.headers.Authorization).toBe("Bearer re_test_key")
    expect(init.headers["Content-Type"]).toBe("application/json")
    expect(init.headers["Idempotency-Key"]).toBe("order-confirmation:order_1")
    expect(JSON.parse(init.body)).toEqual({
      from: "Rapid Fire <orders@example.test>",
      to: ["customer@example.test"],
      subject: "Order #1 confirmed",
      html: "<p>hi</p>",
      text: "hi",
      reply_to: "help@example.test",
    })
  })

  it("forwards only the RFC 8058 unsubscribe headers of marketing mail", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { id: "m1" }))
    await provider().send({
      ...(notification as object),
      content: {
        subject: "s",
        html: "<p>x</p>",
        text: "x",
        headers: {
          "List-Unsubscribe": "<https://shop.example.test/api/email/unsubscribe?t=TOKEN>",
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          Bcc: "attacker@example.test",
          "X-Evil": "1\r\nBcc: attacker@example.test",
        },
      },
    } as never)
    const body = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(body.headers).toEqual({
      "List-Unsubscribe": "<https://shop.example.test/api/email/unsubscribe?t=TOKEN>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    })
  })

  it("sends no headers field for transactional mail", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { id: "t1" }))
    await provider().send(notification)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).not.toHaveProperty("headers")
  })

  it("retries a 429/5xx with the same idempotency key and then succeeds", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(503, { name: "service_unavailable", message: "later" }))
      .mockResolvedValueOnce(jsonResponse(200, { id: "ok" }))
    await expect(provider().send(notification)).resolves.toEqual({ id: "ok" })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1][1].headers["Idempotency-Key"]).toBe("order-confirmation:order_1")
  })

  it("gives up after three attempts and does not leak the key or the recipient", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, { name: "application_error", message: "boom" }))
    const error = await provider().send(notification).catch((e: Error) => e)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect((error as Error).message).toContain("500 application_error: boom")
    expect((error as Error).message).not.toContain("re_test_key")
    expect((error as Error).message).not.toContain("customer@example.test")
  })

  it("does not retry a validation or auth error", async () => {
    fetchMock.mockResolvedValue(jsonResponse(403, { name: "validation_error", message: "domain not verified" }))
    await expect(provider().send(notification)).rejects.toThrow(/403 validation_error/)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("treats a network failure as retryable", async () => {
    fetchMock.mockRejectedValueOnce(new Error("socket hang up")).mockResolvedValueOnce(jsonResponse(200, { id: "x" }))
    await expect(provider().send(notification)).resolves.toEqual({ id: "x" })
  })

  it("refuses a notification without rendered content", async () => {
    await expect(provider().send({ to: "a@b.co", channel: "email", template: "t" } as never)).rejects.toThrow(
      /rendered content/
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("validates its options", () => {
    expect(() => ResendNotificationProviderService.validateOptions({ from: "a" })).toThrow(/api_key/)
    expect(() => ResendNotificationProviderService.validateOptions({ api_key: "k" })).toThrow(/from/)
    expect(() => ResendNotificationProviderService.validateOptions({ api_key: "k", from: "a" })).not.toThrow()
  })
})
