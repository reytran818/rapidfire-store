import { progressMessage, tierAnnouncement, shippingProgress, type ShippingOptionLike } from "../shipping-progress"
import { SHIPPING_TIERS } from "../../content/facts"

const rule = (operator: string, value: string) => ({ attribute: "item_total", operator, value })
const option = (id = "so_1", prices?: ShippingOptionLike["prices"]): ShippingOptionLike => ({
  id,
  prices: prices ?? [
    { currency_code: "usd", amount: 12.99, price_rules: [] },
    { currency_code: "usd", amount: 3.99, price_rules: [rule("gte", "99"), rule("lt", "149")] },
    { currency_code: "usd", amount: 0, price_rules: [rule("gte", "149")] },
  ],
})

const at = (itemTotal: number, options: ShippingOptionLike[] = [option()]) =>
  shippingProgress({ itemTotal, currencyCode: "usd", options })

describe("shippingProgress tier boundaries", () => {
  test("$98.99 is still the first tier and is one cent short", () => {
    const p = at(98.99)!
    expect(p.kind).toBe("reduced")
    expect(p.remainingCents).toBe(1)
    expect(p.nextAmountCents).toBe(399)
  })
  test("$99 reaches the reduced tier and points at free shipping", () => {
    const p = at(99)!
    expect(p.kind).toBe("free-next")
    expect(p.remainingCents).toBe(5000)
  })
  test("$148.99 is one cent short of free shipping", () => {
    const p = at(148.99)!
    expect(p.kind).toBe("free-next")
    expect(p.remainingCents).toBe(1)
  })
  test("$149 gets free shipping", () => {
    const p = at(149)!
    expect(p.kind).toBe("free")
    expect(p.remainingCents).toBe(0)
    expect(p.fillPercent).toBe(100)
  })
  test("the tier key is stable inside a tier and changes between tiers", () => {
    expect(at(10)!.tierKey).toBe(at(98.99)!.tierKey)
    expect(at(99)!.tierKey).not.toBe(at(98.99)!.tierKey)
    expect(at(150)!.tierKey).not.toBe(at(100)!.tierKey)
  })
  test("a promotion that drops the net item total under a tier moves the message back", () => {
    expect(at(120)!.kind).toBe("free-next")
    expect(at(120 - 30)!.kind).toBe("reduced")
  })
  test("fill grows toward the next tier", () => {
    expect(at(49.5)!.fillPercent).toBe(50)
  })
})

describe("shippingProgress reads only what the store returns", () => {
  test("no options, no rules, one tier or a foreign currency shows nothing", () => {
    expect(at(50, [])).toBeNull()
    expect(shippingProgress({ itemTotal: 50, currencyCode: "usd", options: undefined })).toBeNull()
    expect(at(50, [option("a", [{ currency_code: "usd", amount: 12.99, price_rules: [] }])])).toBeNull()
    expect(shippingProgress({ itemTotal: 50, currencyCode: "eur", options: [option()] })).toBeNull()
  })
  test("an unreadable cart total shows nothing", () => {
    expect(at(Number.NaN)).toBeNull()
    expect(shippingProgress({ itemTotal: undefined, currencyCode: "usd", options: [option()] })).toBeNull()
  })
  test("thresholds come from the rules, not from a copy", () => {
    const custom = option("c", [
      { currency_code: "usd", amount: 9, price_rules: [] },
      { currency_code: "usd", amount: 0, price_rules: [rule("gte", "60")] },
    ])
    const p = at(40, [custom])!
    expect(p.kind).toBe("free-next")
    expect(p.remainingCents).toBe(2000)
  })
  test("the setup-store tiers equal the FAQ facts (fixture cross-check only)", () => {
    const p = at(0)!
    expect(p.currentAmountCents).toBe(Math.round(SHIPPING_TIERS.standardFee * 100))
    expect(p.nextAmountCents).toBe(Math.round(SHIPPING_TIERS.reducedFee * 100))
    expect(at(SHIPPING_TIERS.reducedFrom)!.kind).toBe("free-next")
    expect(at(SHIPPING_TIERS.freeFrom)!.kind).toBe("free")
  })
})

describe("wording", () => {
  const say = (n: number) => progressMessage(at(n)!, "usd")
  test("one sentence per tier, with the amounts from the rules", () => {
    expect(say(50)).toBe("Add $49.00 more for $3.99 shipping")
    expect(say(100)).toBe("Add $49.00 more for free shipping")
    expect(say(149)).toBe("You get free shipping")
  })
  test("the announcement carries no running amount, so it is stable inside a tier", () => {
    expect(tierAnnouncement(at(10)!, "usd")).toBe(tierAnnouncement(at(98.99)!, "usd"))
    expect(tierAnnouncement(at(150)!, "usd")).toBe("Your bag gets free shipping.")
  })
  test("no urgency or scarcity words", () => {
    for (const n of [10, 100, 150]) {
      expect(say(n)).not.toMatch(/hurry|only|last|limited|now|today|miss/i)
      expect(tierAnnouncement(at(n)!, "usd")).not.toMatch(/hurry|only|last|limited|now|today|miss/i)
    }
  })
})

describe("shippingProgress rule reading", () => {
  test("a gt rule is exclusive: the tier starts one cent above the value", () => {
    const o = option("g", [
      { currency_code: "usd", amount: 10, price_rules: [] },
      { currency_code: "usd", amount: 0, price_rules: [rule("gt", "100")] },
    ])
    expect(at(100, [o])!.kind).toBe("free-next")
    expect(at(100, [o])!.remainingCents).toBe(1)
    expect(at(100.01, [o])!.kind).toBe("free")
  })
  test("a price with a rule on another attribute is dropped", () => {
    const o = option("f", [
      { currency_code: "usd", amount: 10, price_rules: [] },
      { currency_code: "usd", amount: 0, price_rules: [{ attribute: "region_id", operator: "eq", value: "reg_1" }] },
    ])
    expect(at(500, [o])).toBeNull()
  })
  test("with two options the cheapest applicable one is chosen", () => {
    const express = option("express", [
      { currency_code: "usd", amount: 25, price_rules: [] },
      { currency_code: "usd", amount: 0, price_rules: [rule("gte", "300")] },
    ])
    const p = at(120, [express, option("std")])!
    expect(p.tierKey.startsWith("std:")).toBe(true)
    expect(p.currentAmountCents).toBe(399)
  })
})
