import { audienceCsv, customersCsv, ordersExportCsv } from "../csv"
import { NO_MONEY_DETAIL, type OrderFact } from "../../reports/types"

const fact = (over: Partial<OrderFact> = {}): OrderFact => ({
  id: "o1",
  number: "1001",
  placed_at: "2026-10-10T20:00:00.000Z",
  day: "2026-10-10",
  status: "pending",
  paid: true,
  total_cents: 12_345,
  refunded_cents: 0,
  ...NO_MONEY_DETAIL,
  method: "crypto",
  buyer_key: "c:cus_1",
  legacy: false,
  tester: false,
  first_order: true,
  promotion_discount_cents: 0,
  payment_discount_cents: 0,
  ...over,
})
const customer = (over = {}) => ({
  id: "cus_1",
  email: "a@example.com",
  first_name: "A",
  last_name: "B",
  phone: null,
  has_account: true,
  created_at: "2026-01-02T00:00:00.000Z",
  tier: "gold",
  ...over,
})

const noConsent = () => ({ marketing: "none" as const, suppressed: false })

describe("customersCsv", () => {
  it("adds paid-order count, lifetime revenue and last order from counted orders only", () => {
    const csv = customersCsv(
      [customer()],
      [fact(), fact({ id: "o2", day: "2026-10-11", total_cents: 1_000, refunded_cents: 200 }), fact({ id: "o3", paid: false }), fact({ id: "o4", status: "canceled" })],
      { exclude_testers: true, consent: noConsent }
    )
    const line = csv.replace("﻿", "").trim().split("\r\n")[1]
    expect(line).toBe("cus_1,a@example.com,A,B,,yes,2026-01-02,gold,2,131.45,2026-10-11,none,no")
  })
  it("also leaves out customers staff flagged as testers even with no orders", () => {
    const csv = customersCsv([customer()], [], { exclude_testers: true, tester_customer_ids: new Set(["cus_1"]), consent: noConsent })
    expect(csv.trim().split("\r\n")).toHaveLength(1)
  })
  it("leaves tester customers out unless asked, and guards formulas", () => {
    const facts = [fact({ tester: true })]
    expect(customersCsv([customer()], facts, { exclude_testers: true, consent: noConsent }).trim().split("\r\n")).toHaveLength(1)
    expect(customersCsv([customer()], facts, { exclude_testers: false, consent: noConsent }).trim().split("\r\n")).toHaveLength(2)
    expect(customersCsv([customer({ first_name: "=cmd|' /C calc'!A0" })], [], { exclude_testers: false, consent: noConsent })).toContain("'=cmd")
  })
})

describe("customer export: marketing consent and suppression columns", () => {
  const read = (csv: string) => csv.replace("\ufeff", "").trim().split("\r\n")
  it("adds marketing_consent and suppressed after the existing columns", () => {
    const lookup = (email: string | null | undefined) =>
      email === "a@example.com"
        ? { marketing: "confirmed" as const, suppressed: true }
        : email === "c@example.com"
          ? { marketing: "pending" as const, suppressed: false }
          : { marketing: "none" as const, suppressed: false }
    const csv = customersCsv(
      [customer(), customer({ id: "cus_2", email: "b@example.com" }), customer({ id: "cus_3", email: "c@example.com" }), customer({ id: "cus_4", email: null })],
      [],
      { exclude_testers: false, consent: lookup }
    )
    const lines = read(csv)
    expect(lines[0].split(",").slice(-2)).toEqual(["marketing_consent", "suppressed"])
    expect(lines[1].split(",").slice(-2)).toEqual(["confirmed", "yes"])
    expect(lines[2].split(",").slice(-2)).toEqual(["none", "no"])
    expect(lines[3].split(",").slice(-2)).toEqual(["pending", "no"])
    expect(lines[4].split(",").slice(-2)).toEqual(["none", "no"])
  })
})

describe("audienceCsv (the opted-in audience)", () => {
  it("lists customer ids and emails only, formula guarded", () => {
    const csv = audienceCsv([
      { preference_id: "emlp_1", email: "a@example.com", customer_id: "cus_1" },
      { preference_id: "emlp_2", email: "=cmd@example.com", customer_id: null },
    ])
    const lines = csv.replace("\ufeff", "").trim().split("\r\n")
    expect(lines).toEqual(["customer_id,email", "cus_1,a@example.com", ",'=cmd@example.com"])
  })
})

describe("ordersExportCsv", () => {
  it("has the documented columns and guards cells", () => {
    const csv = ordersExportCsv([
      { fact: fact(), email: "a@example.com", ship_name: "+1 Evil", ship_city: "LA", ship_state: "CA", ship_postal: "90001", items: "2 x Thing (1oz)" },
    ])
    const [head, row] = csv.replace("﻿", "").trim().split("\r\n")
    expect(head.split(",")).toHaveLength(14)
    expect(row).toContain("'+1 Evil")
    expect(row).toContain("123.45")
  })
})
