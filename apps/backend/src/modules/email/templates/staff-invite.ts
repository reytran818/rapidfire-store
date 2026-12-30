import { type Brand, type RenderedEmail, renderDocument } from "./layout"
import type { StaffInviteData } from "./types"

export const STAFF_INVITE_TEMPLATE = "staff-invite"

/** To a person an owner or manager invited to the admin. The link makes the account, so it is for them alone. */
export function renderStaffInvite(data: StaffInviteData, brand: Brand): RenderedEmail {
  return renderDocument(
    {
      subject: "You are invited to the Rapid Fire admin",
      preheader: "Choose your password to join the team.",
      heading: "Join the team",
      hero: { section: "Admin", art: "lock", lines: ["Join the", "team."] },
      blocks: [
        { type: "p", text: "Hi,\nYou have been invited to work in the Rapid Fire admin. Open the link and choose your own password." },
        { type: "button", label: "Accept the invite", url: data.inviteUrl },
        {
          type: "rows",
          rows: [
            ["Your role", data.roleLabel],
            ["Sign in with", data.email],
            ...(data.expires ? [["Link works until", data.expires] as [string, string]] : []),
          ],
        },
        {
          type: "notice",
          title: "This link is only for you",
          lines: ["It works once. Do not forward it. If it has expired, ask the person who invited you for a new one."],
        },
        { type: "link", label: "If the button does not work, copy this link into your browser:", url: data.inviteUrl },
        { type: "p", muted: true, text: "Did not expect this? You can ignore this email. No account is made until the link is used." },
      ],
    },
    brand
  )
}
