/** @jest-environment jsdom */
import { renderToStaticMarkup } from "react-dom/server"
import type { AffiliateDashboard } from "@lib/data/affiliate"
import AffiliateDashboardView from "../dashboard"

jest.mock("react-dom/server", () => jest.requireActual("react-dom/server.node"))
jest.mock("@modules/common/components/localized-client-link", () => () => null)

it("exposes a keyboard-scrollable referral table with one intact commission and its recorded status", () => {
  const data: AffiliateDashboard = {
    affiliate: { name: "Example affiliate", status: "active", rate_percent: 5, hold_days: 14, window_days: 30 },
    codes: [],
    clicks: 0,
    totals: { pending: 123.45, approved: 0, paid: 0, clawback: 0, balance: 0, currency_code: "usd" },
    referrals: [{
      id: "test-referral",
      order_number: "TEST-0012345",
      ordered_at: "2026-12-01T12:00:00Z",
      commission_amount: 123.45,
      currency_code: "usd",
      status: "pending",
      eligible_at: "2026-12-15T12:00:00Z",
    }],
    payouts: [],
  }
  const host = document.createElement("div")
  host.innerHTML = renderToStaticMarkup(<AffiliateDashboardView data={data} />)
  const region = host.querySelector<HTMLElement>('[role="region"][aria-labelledby="aff-orders"]')!

  expect(region).not.toBeNull()
  expect(region.tabIndex).toBe(0)
  expect(host.querySelectorAll('[aria-labelledby="aff-orders"]')).toHaveLength(1)
  expect(Array.from(region.querySelectorAll('th[scope="col"]'), (cell) => cell.textContent))
    .toEqual(["Order", "Date", "Commission", "Status"])
  const [order, , commission, status] = Array.from(region.querySelectorAll("tbody td"))
  expect(order.textContent).toBe("TEST-0012345")
  expect(commission.textContent).toBe("$123.45")
  expect(status.textContent).toMatch(/^PendingPayable from /)
})
