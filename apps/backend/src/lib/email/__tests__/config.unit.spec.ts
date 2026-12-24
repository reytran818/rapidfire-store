import {
  buildNotificationModule,
  DEFAULT_COMPLIANCE_FOOTER,
  isRecipientAllowed,
  loadEmailRuntimeConfig,
  parseEmailList,
  resolveEmailProvider,
  resolveProviderCredentials,
} from "../config"

const dev = { NODE_ENV: "development" }
const prod = { NODE_ENV: "production" }

describe("resolveEmailProvider", () => {
  it("defaults to the local log provider outside production", () => {
    expect(resolveEmailProvider({ ...dev })).toBe("local")
    expect(resolveEmailProvider({})).toBe("local")
  })

  it("refuses to start in production without a provider", () => {
    expect(() => resolveEmailProvider({ ...prod })).toThrow(/EMAIL_PROVIDER is required/)
    expect(() => resolveEmailProvider({ ...prod, EMAIL_PROVIDER: "  " })).toThrow(/EMAIL_PROVIDER is required/)
  })

  it("refuses the log-only provider in production", () => {
    expect(() => resolveEmailProvider({ ...prod, EMAIL_PROVIDER: "local" })).toThrow(/cannot be used/)
  })

  it("accepts an explicit none in production", () => {
    expect(resolveEmailProvider({ ...prod, EMAIL_PROVIDER: "none" })).toBe("none")
  })

  it("accepts resend and sendgrid, case-insensitively", () => {
    expect(resolveEmailProvider({ ...prod, EMAIL_PROVIDER: "Resend" })).toBe("resend")
    expect(resolveEmailProvider({ ...prod, EMAIL_PROVIDER: "SENDGRID" })).toBe("sendgrid")
  })

  it("rejects unknown providers", () => {
    expect(() => resolveEmailProvider({ ...dev, EMAIL_PROVIDER: "mailgun" })).toThrow(/not supported/)
  })
})

describe("provider credentials", () => {
  it("requires the API key and EMAIL_FROM for a real provider", () => {
    expect(() => resolveProviderCredentials("resend", { EMAIL_FROM: "a <a@b.co>" })).toThrow(/RESEND_API_KEY/)
    expect(() => resolveProviderCredentials("resend", { RESEND_API_KEY: "k" })).toThrow(/EMAIL_FROM/)
    expect(() => resolveProviderCredentials("sendgrid", { EMAIL_FROM: "a <a@b.co>" })).toThrow(/SENDGRID_API_KEY/)
  })

  it("returns the credentials", () => {
    expect(
      resolveProviderCredentials("resend", { RESEND_API_KEY: "k", EMAIL_FROM: "RF <o@x.co>", EMAIL_REPLY_TO: "help@x.co" })
    ).toEqual({ apiKey: "k", from: "RF <o@x.co>", replyTo: "help@x.co" })
  })
})

describe("buildNotificationModule", () => {
  const providerOf = (env: Record<string, string>) =>
    (buildNotificationModule(env).options.providers[0] as { resolve: string; id: string; options: Record<string, unknown> })

  it("uses the local provider by default", () => {
    const module = buildNotificationModule({ ...dev })
    expect(module.resolve).toBe("@medusajs/medusa/notification")
    expect(providerOf({ ...dev }).resolve).toBe("@medusajs/medusa/notification-local")
    expect(providerOf({ ...dev }).options.channels).toEqual(["email"])
  })

  it("wires the official SendGrid provider", () => {
    const p = providerOf({ ...prod, EMAIL_PROVIDER: "sendgrid", SENDGRID_API_KEY: "SG.x", EMAIL_FROM: "RF <o@x.co>" })
    expect(p.resolve).toBe("@medusajs/medusa/notification-sendgrid")
    expect(p.options).toMatchObject({ api_key: "SG.x", from: "RF <o@x.co>", channels: ["email"] })
  })

  it("wires the custom Resend provider", () => {
    const p = providerOf({ ...prod, EMAIL_PROVIDER: "resend", RESEND_API_KEY: "re_x", EMAIL_FROM: "RF <o@x.co>" })
    expect(p.resolve).toBe("./src/modules/email")
    expect(p.id).toBe("resend")
    expect(p.options).toMatchObject({ api_key: "re_x", from: "RF <o@x.co>", channels: ["email"] })
  })

  it("keeps a healthy module for none", () => {
    expect(providerOf({ ...prod, EMAIL_PROVIDER: "none" }).resolve).toBe("@medusajs/medusa/notification-local")
  })

  it("throws at startup for a production config without a provider or key", () => {
    expect(() => buildNotificationModule({ ...prod })).toThrow(/EMAIL_PROVIDER is required/)
    expect(() => buildNotificationModule({ ...prod, EMAIL_PROVIDER: "resend", EMAIL_FROM: "a <a@b.co>" })).toThrow(
      /RESEND_API_KEY/
    )
  })
})

describe("runtime config and the lower-environment gate", () => {
  it("parses the staff list, dropping junk and duplicates", () => {
    expect(parseEmailList("Ops@X.co, bad, ops@x.co ; two@y.co")).toEqual(["ops@x.co", "two@y.co"])
    expect(parseEmailList(undefined)).toEqual([])
  })

  it("reads URLs without trailing slashes and falls back to the placeholder footer", () => {
    const c = loadEmailRuntimeConfig({ STOREFRONT_URL: "https://shop.example/", STAFF_ALERT_EMAILS: "o@x.co" })
    expect(c.storefrontUrl).toBe("https://shop.example")
    expect(c.staffRecipients).toEqual(["o@x.co"])
    expect(c.complianceFooter).toBe(DEFAULT_COMPLIANCE_FOOTER)
    expect(loadEmailRuntimeConfig({ EMAIL_COMPLIANCE_FOOTER: "Real text" }).complianceFooter).toBe("Real text")
  })

  const gate = (env: Record<string, string>, to: string) => isRecipientAllowed(to, loadEmailRuntimeConfig(env))

  it("only mails allow-listed addresses when a real provider runs outside production", () => {
    const env = { NODE_ENV: "development", EMAIL_PROVIDER: "resend", EMAIL_DEV_ALLOWLIST: "me@x.co,@team.co" }
    expect(gate(env, "ME@x.co")).toBe(true)
    expect(gate(env, "anyone@team.co")).toBe(true)
    expect(gate(env, "customer@gmail.com")).toBe(false)
    expect(gate({ NODE_ENV: "development", EMAIL_PROVIDER: "sendgrid" }, "me@x.co")).toBe(false)
  })

  it("does not gate production, the local provider or none", () => {
    expect(gate({ NODE_ENV: "production", EMAIL_PROVIDER: "resend" }, "c@gmail.com")).toBe(true)
    expect(gate({ NODE_ENV: "development" }, "c@gmail.com")).toBe(true)
  })
})
