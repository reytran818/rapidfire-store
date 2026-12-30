import { renderToStaticMarkup } from "react-dom/server"
import type { Loyalty } from "@lib/data/loyalty"
import RewardsPanel from "../../rewards-panel"

const zero = { program: { enabled: false, tiers: [] }, recent_entries: [], pending_entries: [], store_credit_cents: 0, available_cents: 0, pending_cents: 0, reserved_cents: 0, clawback_cents: 0, tier: "gold" }
const off = (over: object) => ({ ...zero, ...over }) as unknown as Loyalty

it("renders nothing with rewards off and every figure zero, or when rewards are unavailable", () => {
  expect(renderToStaticMarkup(<RewardsPanel loyalty={off({})} />)).toBe("")
  expect(renderToStaticMarkup(<RewardsPanel loyalty={null} />)).toBe("")
})

it.each([
  ["a balance", { store_credit_cents: 100, available_cents: 100 }],
  ["pending credit", { pending_cents: 250 }],
  ["an amount owed", { clawback_cents: 300 }],
  ["history", { recent_entries: [{ id: "e1", label: "Opening balance", delta_credit_cents: 100, created_at: "2026-01-01T00:00:00Z" }] }],
])("shows the customer's own %s as plain facts with rewards off, with no earning offer", (_n, over) => {
  const html = renderToStaticMarkup(<RewardsPanel loyalty={off(over)} />)
  expect(html).toContain('data-testid="rewards-panel"')
  expect(html).not.toContain("rewards-program-note")
  expect(html).not.toContain("rewards-tier")
  expect(html).not.toMatch(/You earn|cash back/i)
})
