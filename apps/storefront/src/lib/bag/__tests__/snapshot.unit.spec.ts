/** @jest-environment jsdom */
import { isBundleLine } from "@lib/context/bag-context"
import { readBagSnapshot, writeBagSnapshot } from "../snapshot"

jest.mock("@lib/context/bag-context", () => ({ isBundleLine: (l: { metadata?: { bundle?: { instance_id?: string } } | null }) => !!l.metadata?.bundle?.instance_id }))

const line = (id: string, metadata: object | null) => ({ id, variant_id: "variant_1", title: "Blue Dream", unit_price: 10, quantity: 1, metadata })
const cart = { id: "cart_1", updated_at: "2026-12-29T00:00:00.000Z", currency_code: "usd", items: [line("a", { bundle: { instance_id: "deal_1", deal_title: "Mix" }, note: "private" }), line("b", { note: "private" }), line("c", null)] }

beforeEach(() => localStorage.clear())

it("keeps the bundle mark of a line, so that an early plus does not touch it, and nothing else of its metadata", () => {
  writeBagSnapshot(cart as never)
  const lines = readBagSnapshot()!.lines
  expect(lines.map((l) => isBundleLine(l))).toEqual([true, false, false])
  expect(lines.map((l) => l.metadata)).toEqual([{ bundle: { instance_id: "deal_1", deal_title: "Mix" } }, null, null])
})

it("drops a copy from before the mark was kept", () => {
  writeBagSnapshot(cart as never)
  const [key] = Object.keys(localStorage)
  localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), v: 1 }))
  expect(readBagSnapshot()).toBeNull()
})
