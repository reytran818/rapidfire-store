import sharp from "sharp"
import { medusaIntegrationTestRunner } from "@medusajs/test-utils"
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils"
import { createUserAccountWorkflow } from "@medusajs/core-flows"
import { staffService } from "../../src/lib/staff/service"

jest.setTimeout(180000)

// Two things only the running server shows: that our photo step runs after Medusa has read the files (and before it
// stores them), and that a staff email tried at the shoppers' sign-in is noticed.
//   DB_USERNAME=... DB_TEMP_NAME=rf_itest_<lane>_http npm run test:integration:http -- admin-upload-and-login-watch
medusaIntegrationTestRunner({
  dbName: process.env.DB_TEMP_NAME,
  testSuite: ({ api, getContainer }) => {
    const email = "staff@example.com"
    const password = "a-long-example-password"
    const signIn = async () => {
      const container = getContainer()
      const auth = container.resolve(Modules.AUTH) as any
      const { authIdentity } = await auth.register("emailpass", { body: { email, password } })
      const { result: user } = await createUserAccountWorkflow(container).run({ input: { userData: { email }, authIdentityId: authIdentity.id } })
      await staffService(container).createStaffRoleAssignments([{ user_id: user.id, role: "owner" }] as any)
      const { data } = await api.post("/auth/user/emailpass", { email, password })
      return { authorization: `Bearer ${data.token}` }
    }
    const jpeg = () => sharp({ create: { width: 3000, height: 1500, channels: 3, background: "#c81478" } }).jpeg().toBuffer()
    const upload = async (headers: Record<string, string>) => {
      const form = new FormData()
      form.append("files", new Blob([new Uint8Array(await jpeg())], { type: "image/jpeg" }), "photo.jpg")
      return (await api.post("/admin/uploads", form, { headers })).data.files[0] as { id: string; url: string }
    }

    it("stores a web-ready photo, and a certificate as it was", async () => {
      const headers = await signIn()
      const photo = await upload(headers)
      const files = getContainer().resolve(Modules.FILE) as any
      const meta = await sharp(await files.getAsBuffer(photo.id)).metadata()
      expect(photo.url).toMatch(/photo\.webp$/)
      expect([meta.format, meta.width, meta.height]).toEqual(["webp", 2560, 1280])
      const kept = await upload({ ...headers, "x-keep-original": "1" })
      expect(kept.url).toMatch(/photo\.jpg$/)
      expect((await files.getAsBuffer(kept.id)).equals(await jpeg())).toBe(true)
      await files.deleteFiles([photo.id, kept.id])
    })

    it("emails a staff invite, says so, and keeps its link out of the records", async () => {
      const headers = await signIn()
      const { data } = await api.post("/admin/staff/invites", { email: "new@example.com", role: "support" }, { headers })
      expect(data).toMatchObject({ emailed: true, invite: { email: "new@example.com", role: "support" } })
      const again = (await api.post(`/admin/staff/invites/${data.invite.id}/resend`, {}, { headers })).data
      expect([again.emailed, again.token === data.token]).toEqual([true, false])
      const rows = await (getContainer().resolve(Modules.NOTIFICATION) as any).listNotifications({ template: "staff-invite" })
      expect(rows.map((row: any) => [row.to, row.status])).toEqual([["new@example.com", "success"], ["new@example.com", "success"]])
      expect(JSON.stringify(rows.map((row: any) => row.idempotency_key))).not.toContain(again.token)
    })

    it("notices a staff email at the shoppers' sign-in, not a shopper's own mistake", async () => {
      await signIn()
      const attempts = async () => {
        const { data } = await (getContainer().resolve(ContainerRegistrationKeys.QUERY) as any).graph({ entity: "staff_audit_entry", fields: ["path", "action", "source"] })
        return data.filter((row: any) => row.source === "auth").map((row: any) => row.path).sort()
      }
      const wrong = (path: string, who: string) => api.post(path, { email: who, password: "wrong" }).catch((e: any) => expect(e.response.status).toBe(401))
      await wrong("/auth/customer/emailpass", "shopper@example.com")
      await wrong("/auth/customer/emailpass", email)
      await wrong("/auth/user/emailpass", email)
      await wrong("/auth/us%65r/emailpass", "nobody@example.com")
      await new Promise((done) => setTimeout(done, 1000))
      expect(await attempts()).toEqual(["/auth/customer/emailpass", "/auth/user/emailpass", "/auth/user/emailpass"])
    })
  },
})
