import { blockSocialIdentityCustomerCreate } from "../block-core-create"

function run(opts: { identityId?: string; provider?: string; providers?: Array<{ provider: string; entity_id: string }>; body?: Record<string, unknown>; throws?: boolean }) {
  const retrieve = jest.fn(async () => {
    if (opts.throws) throw new Error("not found")
    return { provider_identities: opts.providers ?? [] }
  })
  const req = {
    auth_context: opts.identityId ? { auth_identity_id: opts.identityId, auth_provider: opts.provider ?? "emailpass", actor_id: "" } : undefined,
    body: opts.body ?? {},
    scope: { resolve: () => ({ retrieveAuthIdentity: retrieve }) },
  } as never
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() }
  const next = jest.fn()
  return blockSocialIdentityCustomerCreate(req, res as never, next).then(() => ({ res, next, req: req as { body: Record<string, unknown> } }))
}

const emailpass = [{ provider: "emailpass", entity_id: "me@example.com" }]

describe("POST /store/customers guard", () => {
  it("lets an emailpass identity create its own customer", async () => {
    const { next, res } = await run({ identityId: "au_1", providers: emailpass, body: { email: "me@example.com", first_name: "Me" } })
    expect(next).toHaveBeenCalled()
    expect(res.status).not.toHaveBeenCalled()
  })

  it("trims the typed email and hands the core route the exact login", async () => {
    const { next, req } = await run({ identityId: "au_1", providers: emailpass, body: { email: "  me@example.com " } })
    expect(next).toHaveBeenCalled()
    expect(req.body.email).toBe("me@example.com")
  })

  it("refuses a different email with a 400", async () => {
    const { next, res } = await run({ identityId: "au_1", providers: emailpass, body: { email: "victim@example.com" } })
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(400)
  })

  it("refuses a case change: the identifier must match exactly", async () => {
    const { next, res } = await run({ identityId: "au_1", providers: emailpass, body: { email: "Me@example.com" } })
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(400)
  })

  it("refuses a non-string email", async () => {
    const { next, res } = await run({ identityId: "au_1", providers: emailpass, body: { email: ["me@example.com"] } })
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(400)
  })

  it("still refuses a Google or Apple identity", async () => {
    const { next, res } = await run({ identityId: "au_2", provider: "google", providers: [{ provider: "google", entity_id: "sub" }], body: { email: "me@example.com" } })
    expect(next).not.toHaveBeenCalled()
    expect(res.status).toHaveBeenCalledWith(403)
  })

  it("leaves a request with no token unchanged", async () => {
    const { next, res } = await run({ body: { email: "anyone@example.com" } })
    expect(next).toHaveBeenCalled()
    expect(res.status).not.toHaveBeenCalled()
  })
})
