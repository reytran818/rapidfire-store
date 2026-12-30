import { type Block, type Brand, type RenderedEmail, renderDocument } from "./layout"
import type { AccountLinkData } from "./types"

export const CLAIM_TEMPLATE = "claim-your-account"
export const PASSWORD_RESET_TEMPLATE = "password-reset"

function greeting(firstName: string | null): string {
  return firstName ? `Hi ${firstName},` : "Hi,"
}

/** Claim-your-account (imported customers) and password reset (everyone else). */
export function renderAccountLink(data: AccountLinkData, brand: Brand): RenderedEmail {
  const minutes = data.expiresInMinutes
  const expiry =
    data.audience === "staff"
      ? "If it has expired, request a new reset link from the admin sign-in page."
      : data.kind === "claim"
        ? 'If it has expired, choose "Forgot password?" on the sign-in page to request a new link.'
        : 'If it has expired, request a new one from the sign-in page with "Forgot password".'

  const blocks: Block[] = []
  let subject: string
  let heading: string
  let preheader: string

  if (data.kind === "claim") {
    subject = "Claim your Rapid Fire account"
    heading = "Claim your account"
    preheader = `Choose a password to use your account. The link expires in ${minutes} minutes.`
    blocks.push(
      {
        type: "p",
        text:
          `${greeting(data.firstName)}\n` +
          "Rapid Fire has a new store, and your account came with you, including your order history. " +
          "Choose a password to start using it.",
      },
      { type: "button", label: "Choose your password", url: data.resetUrl }
    )
  } else {
    subject = data.audience === "staff" ? "Reset your Rapid Fire admin password" : "Reset your Rapid Fire password"
    heading = "Reset your password"
    preheader = `Use this link to choose a new password. It expires in ${minutes} minutes.`
    blocks.push(
      {
        type: "p",
        text: `${greeting(data.firstName)}\nWe received a request to reset the password on your Rapid Fire account.`,
      },
      { type: "button", label: "Choose a new password", url: data.resetUrl }
    )
  }

  blocks.push(
    { type: "notice", title: `Use once within ${minutes} minutes`, lines: [expiry] },
    { type: "link", label: "If the button does not work, copy this link into your browser:", url: data.resetUrl },
    {
      type: "p",
      muted: true,
      text:
        data.kind === "claim"
          ? "Did not ask for this? You can ignore this email. Nothing changes until a password is set."
          : "Did not ask for this? You can ignore this email. Your password stays the same.",
    }
  )

  return renderDocument({
    subject, preheader, heading, blocks,
    hero: {
      section: data.audience === "staff" ? "Admin" : "Account",
      art: "lock",
      lines: data.kind === "claim" ? ["Claim your", "account."] : ["Reset your", "password."],
    },
  }, brand)
}
