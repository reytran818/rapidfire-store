import { friendsAccount } from "../account"

const sql: string[] = []
const rows = [
  { state: "reversed", joined_at: new Date("2026-12-01"), earned_at: new Date("2026-12-09"), amount: 1000 },
]
const db = { execute: jest.fn(async (text: string) => { sql.push(text); return text.includes("friend_reward") ? rows : [{ code: "ABC" }] }) }

jest.mock("../../data-requests/writer-guard", () => ({ withDataWriteLock: (_s: unknown, work: () => unknown) => work() }))
jest.mock("../../loyalty/service", () => ({
  ensureAccount: async () => ({ id: "acct" }),
  loyaltyService: () => ({
    friendTransaction: (work: (d: typeof db) => unknown) => work(db),
    summarize: async () => ({ store_credit_cents: 0, available_cents: 0 }),
  }),
}))
jest.mock("../../../modules/loyalty/lib/friends", () => ({
  configuration: async () => ({ active: true, terms: { sender: 1000 } }),
  personalCode: async () => "ABC",
  bind: jest.fn(),
}))

it("lists taken back invitations without amounts, reasons or ids, and never asks for refused ones", async () => {
  const result = await friendsAccount({} as never, "cus_1")
  const query = sql.find(text => text.includes("from friend_reward"))
  expect(query).toContain("'reversed'")
  expect(query).not.toContain("refused")
  expect(result?.events.map(event => event.state)).toEqual(["reversed"])
  expect(result?.events.every(event => event.points === 0)).toBe(true)
  expect(JSON.stringify(result?.events)).not.toMatch(/reason|order|sender|friend_id/)
})
