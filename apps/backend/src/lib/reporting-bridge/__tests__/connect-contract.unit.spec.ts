import { authenticate } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { GET } from "@medusajs/medusa/api/admin/users/me/route"

it("Medusa 2.21.2 authenticates Basic secret keys as the key, then native users/me returns not_found", async () => {
  const remoteQuery = jest.fn(async () => [])
  const keyAuth = jest.fn(async () => ({ id: "apk_test", created_by: "user_creator", type: "secret" }))
  const req = {
    headers: { authorization: `Basic ${Buffer.from("sk_unit_fixture:").toString("base64")}` },
    scope: { resolve: (key: string) => {
      if (key === Modules.API_KEY) return { authenticate: keyAuth }
      if (key === ContainerRegistrationKeys.REMOTE_QUERY) return remoteQuery
      if (key === ContainerRegistrationKeys.LOGGER) return { error: jest.fn() }
      throw new Error("Unexpected dependency")
    } },
    queryConfig: { fields: ["id"] },
    auth_context: undefined as unknown,
  }
  const next = jest.fn()
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() }
  await authenticate("user", ["api-key"])(req as never, res as never, next)
  expect(next).toHaveBeenCalledWith()
  expect(keyAuth).toHaveBeenCalledWith("sk_unit_fixture")
  expect(req.auth_context).toMatchObject({ actor_id: "apk_test", actor_type: "api-key" })
  await expect(GET(req as never, res as never)).rejects.toMatchObject({ type: "not_found" })
  expect(remoteQuery).toHaveBeenCalledWith(expect.objectContaining({ __value: { user: expect.objectContaining({ __args: { id: "apk_test" } }) } }))
  expect(res.json).not.toHaveBeenCalled()
})
