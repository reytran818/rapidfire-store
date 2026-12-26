import { remainingReward, earnCents, nextEarningStep } from "../lib/earn"

const base = {
  earnedCents: 120, itemValueCents: 10000, shippingCents: 1299, taxCents: 1000, storeCreditCents: 4000,
  returns: [{ id: "return_a", valueCents: 2500, receivedCents: 2500 }],
  refunds: [{ id: "refund_b", amountCents: 2500, allocation: {
    items_cents: 2500, shipping_cents: 0, tax_cents: 0, return_links: [],
  } }],
}

describe("attributed reward reversal", () => {
  it.each([[120, 4000, 60], [200, 0, 100]])("adds independent returns and item refunds with %i earned cents", (earnedCents, storeCreditCents, expected) => {
    expect(remainingReward({ ...base, earnedCents, storeCreditCents }).targetNetCents).toBe(expected)
  })
  it.each([[0, 60], [1000, 72], [2500, 90]])("subtracts only %i cents linked to the received return", (overlap, expected) => {
    const refunds = [{ ...base.refunds[0], allocation: { ...base.refunds[0].allocation,
      return_links: overlap ? [{ return_item_id: "return_a", amount_cents: overlap }] : [],
    } }]
    expect(remainingReward({ ...base, refunds }).targetNetCents).toBe(expected)
  })
  it("combines separate cent-sized losses before rounding once", () => {
    expect(remainingReward({ ...base,
      returns: [{ id: "return_a", valueCents: 25, receivedCents: 25 }],
      refunds: [{ ...base.refunds[0], amountCents: 25, allocation: { ...base.refunds[0].allocation, items_cents: 25 } }],
    }).targetNetCents).toBe(119)
  })
  it("handles refund-before-receipt and split refunds without double counting", () => {
    const refunds = [1000, 1500].map((cents, i) => ({ id: `refund_${i}`, amountCents: cents, allocation: {
      items_cents: cents, shipping_cents: 0, tax_cents: 0,
      return_links: [{ return_item_id: "return_a", amount_cents: cents }],
    } }))
    for (const receivedCents of [0, 1, 999, 1500, 2500]) {
      expect(remainingReward({ ...base, refunds, returns: [{ ...base.returns[0], receivedCents }] }).targetNetCents).toBe(90)
    }
    expect(remainingReward({ ...base, refunds: [...refunds, base.refunds[0]] }).targetNetCents).toBe(60)
  })
  it("rejects unknown returns, excessive overlap and missing attribution", () => {
    for (const return_links of [undefined, [{ return_item_id: "foreign", amount_cents: 100 }], [{ return_item_id: "return_a", amount_cents: 2501 }]]) {
      expect(() => remainingReward({ ...base, refunds: [{ ...base.refunds[0], allocation: { ...base.refunds[0].allocation, return_links } }] } as never)).toThrow(/attribution|allocation|return/i)
    }
  })
  it("counts a booked refund as it is and holds only the refund being entered to what is left", () => {
    const refund = (id: string, amountCents: number, return_item_id: string, booked?: boolean) => ({ id, amountCents, booked,
      allocation: { items_cents: amountCents, shipping_cents: 0, tax_cents: 0, return_links: [{ return_item_id, amount_cents: amountCents }] } })
    // The return is worth 25.00: 30.00 were booked on it before, and 5.00 on a return line that is gone.
    const booked = [refund("over", 3000, "return_a", true), refund("gone", 500, "foreign", true)]
    expect(remainingReward({ ...base, refunds: booked }).refundedRatio).toBe(0.35)
    for (const refunds of [[...booked, refund("new", 1, "return_a")], [refund("new", 1, "return_a"), ...booked]]) {
      expect(() => remainingReward({ ...base, refunds })).toThrow("exceeds the return line's item value")
    }
    expect(() => remainingReward({ ...base, refunds: [refund("part", 2000, "return_a", true), refund("new", 501, "return_a")] })).toThrow("exceeds the return line's item value")
    expect(remainingReward({ ...base, refunds: [refund("part", 2000, "return_a", true), refund("new", 500, "return_a")] }).refundedRatio).toBe(0.25)
  })
  it("finds the same loss for the returns of one order line together as for each alone, unless units moved between them", () => {
    let seed = 2612
    const integer = (max: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % (max + 1) }
    for (let sample = 0; sample < 1000; sample++) {
      // Every return got at most what it asked for, and no refund is above its return's value.
      const rows = Array.from({ length: 1 + integer(3) }, (_, index) => {
        const valueCents = 1 + integer(2000)
        return { id: `r${index}`, itemId: "line", valueCents, receivedCents: integer(valueCents), cash: integer(valueCents) }
      })
      const refunds = rows.filter((row) => row.cash).map((row) => ({ id: `cash_${row.id}`, amountCents: row.cash, booked: true, allocation: {
        items_cents: row.cash, shipping_cents: 0, tax_cents: 0, return_links: [{ return_item_id: row.id, amount_cents: row.cash }] } }))
      const alone = rows.reduce((sum, row) => sum + Math.max(row.cash, row.receivedCents), 0)
      expect(remainingReward({ ...base, itemValueCents: 10000, returns: rows, refunds, reverseOnFullCashRefund: false }).refundedRatio).toBe(alone / 10000)
    }
  })
  it("reverses cancellation and full cash refunds without historical attribution", () => {
    expect(remainingReward({ ...base, canceled: true, refunds: [] }).targetNetCents).toBe(0)
    expect(remainingReward({ ...base, refunds: [{ id: "full", amountCents: 8299 }] }).targetNetCents).toBe(0)
  })
  it("deduplicates IDs and refuses conflicting copies", () => {
    expect(remainingReward({ ...base, returns: [...base.returns, ...base.returns], refunds: [...base.refunds, ...base.refunds] }).targetNetCents).toBe(60)
    expect(() => remainingReward({ ...base, refunds: [...base.refunds, { ...base.refunds[0], amountCents: 2000 }] })).toThrow(/conflict/i)
  })

  it("preserves the exact kept share and ledger sum across 2000 generated combinations and event permutations", () => {
    let seed = 4317
    const integer = (max: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % (max + 1) }
    for (let sample = 0; sample < 2000; sample++) {
      const itemValueCents = 100 + integer(1000000)
      const storeCreditCents = integer(itemValueCents - 1)
      const earnedCents = earnCents(itemValueCents - storeCreditCents, [1.5, 2, 3, 5][integer(3)])
      const returnedA = integer(Math.floor(itemValueCents / 4))
      const returnedB = integer(Math.floor(itemValueCents / 4))
      const overlapA = integer(returnedA)
      const overlapB = integer(returnedB)
      const independent = integer(itemValueCents - returnedA - returnedB)
      const shippingCents = 1 + integer(3000)
      const taxCents = 1 + integer(10000)
      const shippingRefund = integer(shippingCents)
      const taxRefund = integer(taxCents)
      const input = {
        earnedCents, itemValueCents, shippingCents, taxCents, storeCreditCents,
        returns: [{ id: "a", valueCents: returnedA, receivedCents: returnedA }, { id: "b", valueCents: returnedB, receivedCents: returnedB }],
        refunds: [
          { id: "ra", amountCents: overlapA, allocation: { items_cents: overlapA, shipping_cents: 0, tax_cents: 0, return_links: overlapA ? [{ return_item_id: "a", amount_cents: overlapA }] : [] } },
          { id: "rb", amountCents: overlapB, allocation: { items_cents: overlapB, shipping_cents: 0, tax_cents: 0, return_links: overlapB ? [{ return_item_id: "b", amount_cents: overlapB }] : [] } },
          { id: "independent", amountCents: independent, allocation: { items_cents: independent, shipping_cents: 0, tax_cents: 0, return_links: [] } },
          { id: "nonitems", amountCents: shippingRefund + taxRefund, allocation: { items_cents: 0, shipping_cents: shippingRefund, tax_cents: taxRefund, return_links: [] } },
        ],
        capturedCents: itemValueCents + shippingCents + taxCents - storeCreditCents,
      }
      const kept = itemValueCents - returnedA - returnedB - independent
      const product = BigInt(earnedCents) * BigInt(kept)
      const divisor = BigInt(itemValueCents)
      const fullyRefunded = input.refunds.reduce((sum, row) => sum + row.amountCents, 0) >= input.capturedCents
      const expected = fullyRefunded ? 0 : Number(product / divisor + (product % divisor * 2n >= divisor ? 1n : 0n))
      // Complete cash reversal must be independent of every historical attribution gap and its position.
      const fullRefunds = [...input.refunds, { id: "final", amountCents: Math.max(0, input.capturedCents - input.refunds.reduce((sum, row) => sum + row.amountCents, 0)) }]
      for (let missing = 0; missing < input.refunds.length; missing++) {
        const gaps = fullRefunds.map((row, index) => index === missing ? { id: row.id, amountCents: row.amountCents } : row)
        for (const refunds of [gaps, [...gaps].reverse()]) {
          expect(remainingReward({ ...input, refunds }).targetNetCents).toBe(0)
        }
      }
      const result = remainingReward(input).targetNetCents
      expect(result).toBe(expected)
      expect(Number.isInteger(result) && result >= 0 && result <= earnedCents).toBe(true)
      const events = [...input.returns.map((row) => ({ kind: "return", row })), ...input.refunds.map((row) => ({ kind: "refund", row }))]
      for (const sequence of [events, [...events].reverse(), [events[3], events[0], events[5], events[1], events[4], events[2]]]) {
        const observed = { ...input, returns: input.returns.map((row) => ({ ...row, receivedCents: 0 })), refunds: [] as typeof input.refunds }
        let ledger = earnedCents
        for (const event of sequence) {
          if (event.kind === "return") observed.returns.find((row) => row.id === event.row.id)!.receivedCents = (event.row as typeof input.returns[number]).receivedCents
          else observed.refunds.push(event.row as typeof input.refunds[number])
          const targetNetCents = remainingReward(observed).targetNetCents
          ledger += nextEarningStep({ targetNetCents, appliedCents: ledger, released: true }).deltaCents
          expect(ledger).toBe(targetNetCents)
        }
        expect(ledger).toBe(expected)
        expect(remainingReward({ ...observed, returns: [...observed.returns].reverse(), refunds: [...observed.refunds].reverse() }).targetNetCents).toBe(expected)
      }
    }
  })
})
