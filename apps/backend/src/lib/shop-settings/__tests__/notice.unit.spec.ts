// The security notice for a changed alert list must go out on EVERY change: set, reset, set the same list again.
const sent: string[] = []
const seen = new Set<string>()
jest.mock("../../email/send", () => ({
  digest: (v: string) => v.slice(0, 10),
  // Behaves like the notification module: a key that was used before is a duplicate and sends nothing.
  sendEmail: jest.fn(async (_scope: unknown, input: { idempotencyKey: string; to: string }) => {
    if (seen.has(input.idempotencyKey)) return { status: "duplicate" }
    seen.add(input.idempotencyKey)
    sent.push(input.to)
    return { status: "sent" }
  }),
}))
jest.mock("../../email/config", () => ({ loadEmailRuntimeConfig: () => ({ backendUrl: "https://admin.example.com", storefrontUrl: "https://shop.example.com", complianceFooter: "x", supportEmail: "" }) }))

import { sendAlertListNotice } from "../notice"

const scope = { resolve: () => ({ warn: () => undefined }) }
const base = { key: "alerts.security", oldSecurity: ["old@example.com"], newSecurity: ["new@example.com"] }

describe("alert list notice", () => {
  beforeEach(() => { sent.length = 0; seen.clear() })

  it("warns the old list on set, reset and the same set again (three notices, not two)", async () => {
    const A = ["a@example.com"]
    await sendAlertListNotice(scope, { ...base, oldList: ["old@example.com"], newList: A, changeId: "change-1" })
    await sendAlertListNotice(scope, { ...base, oldList: A, newList: ["old@example.com"], changeId: "change-2" })
    await sendAlertListNotice(scope, { ...base, oldList: ["old@example.com"], newList: A, changeId: "change-3" })
    expect(sent.filter((to) => to === "old@example.com")).toHaveLength(3)
  })

  it("a repeated delivery of the SAME change is still sent once", async () => {
    const input = { ...base, oldList: ["old@example.com"], newList: ["a@example.com"], changeId: "same" }
    await sendAlertListNotice(scope, input)
    await sendAlertListNotice(scope, input)
    expect(sent.filter((to) => to === "old@example.com")).toHaveLength(1)
  })
})
