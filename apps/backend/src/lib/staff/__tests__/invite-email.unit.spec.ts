import { Modules } from "@medusajs/framework/utils"
import { loadEmailRuntimeConfig } from "../../email/config"
import { emailStaffInvite, INVITE_EMAILS_PER_HOUR } from "../invite-email"
import { renderStaffInvite } from "../../../modules/email/templates/staff-invite"
import { sendEmail } from "../../email/send"

jest.mock("../../email/send", () => ({ ...jest.requireActual("../../email/send"), sendEmail: jest.fn() }))
const spy = sendEmail as jest.MockedFunction<typeof sendEmail>

const invite = { id: "invite_01EXAMPLE", email: "new@example.com", role: "support" as const, expires_at: "2027-01-02T20:00:00.000Z" }
const config = { ...loadEmailRuntimeConfig({}), provider: "resend" as const, backendUrl: "https://api.example.com" }
const scope = (sentBefore = 0) => ({
  resolve: (key: string) => (key === Modules.NOTIFICATION ? { listNotifications: async () => Array(sentBefore).fill({ id: "n" }) } : { warn() {}, info() {}, error() {} }),
})

describe("the staff invite email", () => {
  beforeEach(() => spy.mockReset())

  it("carries the link, the role and the time zone of the end time, in both parts", async () => {
    spy.mockResolvedValue({ status: "sent" })
    expect(await emailStaffInvite(scope(), invite, "tok/en+1", config)).toBe(true)
    const input = spy.mock.calls[0][1]
    for (const part of [input.rendered.html, input.rendered.text]) {
      expect(part).toContain("https://api.example.com/app/invite?token=tok%2Fen%2B1")
      expect(part).toMatch(/January 2, 2027.*12:00.*Pacific time/)
    }
    expect(input).toMatchObject({ to: "new@example.com", template: "staff-invite", resource: { type: "invite", id: invite.id } })
    expect(input.idempotencyKey).not.toContain("tok/en+1")
    expect(input.rendered.subject).not.toContain("support")
    expect(input.rendered.text).toContain("This is a work message for Rapid Fire staff.")
    expect(input.rendered.text).not.toContain("activity on your Rapid Fire account")
  })

  it("answers false when it was not sent, and never throws", async () => {
    spy.mockResolvedValue({ status: "failed", reason: "down" })
    expect(await emailStaffInvite(scope(), invite, "t", config)).toBe(false)
    spy.mockRejectedValue(new Error("down"))
    expect(await emailStaffInvite(scope(), invite, "t", config)).toBe(false)
    spy.mockClear()
    expect(await emailStaffInvite(scope(INVITE_EMAILS_PER_HOUR), invite, "t", config)).toBe(false)
    expect(await emailStaffInvite(scope(), invite, "t", { ...config, provider: "none" })).toBe(false)
    expect(spy).not.toHaveBeenCalled()
  })

  it("escapes the address", () => {
    const { html } = renderStaffInvite(
      { email: "<b>@example.com", roleLabel: "Support", inviteUrl: "https://api.example.com/app/invite?token=t", expires: null },
      { storefrontUrl: "https://shop.example.com", complianceFooter: "", supportEmail: null }
    )
    expect(html).not.toContain("<b>@")
  })
})
