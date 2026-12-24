import Anthropic from "@anthropic-ai/sdk"
import { buildForecast } from "../build"
import {
  allowedNumbers,
  buildBriefFacts,
  composeBrief,
  isBriefHour,
  numbersIn,
  renderDeterministicBrief,
  validateBriefNumbers,
  weekKey,
  type BriefClient,
} from "../brief"
import { historyStarter, input, inventory, NOW, order, product } from "./fixtures"

function forecast() {
  const orders = [historyStarter(120)]
  for (let d = 1; d < 60; d++) orders.push(order([{ variant: "A_v1", product: "A", qty: 1 }], { daysAgo: d }))
  return buildForecast(
    input({
      products: [product("A", { title: "Alpha Kush 3.5g" }), product("D", { title: "Dusty Pen" })],
      inventory: [inventory("A_item", 2), inventory("D_item", 9)],
      orders,
    })
  )
}

/** A fake Claude client returning the given text (or stop reason). */
function fakeClient(text: string, stopReason: Anthropic.StopReason = "end_turn"): BriefClient & { calls: unknown[] } {
  const calls: unknown[] = []
  return {
    calls,
    messages: {
      create: async (params: unknown) => {
        calls.push(params)
        return {
          id: "msg_1",
          type: "message",
          role: "assistant",
          model: "claude-opus-5-5",
          stop_reason: stopReason,
          stop_sequence: null,
          content: text ? [{ type: "text", text, citations: null }] : [],
          usage: { input_tokens: 1, output_tokens: 1 },
        }
      },
    },
  } as unknown as BriefClient & { calls: unknown[] }
}

describe("brief timing", () => {
  it("week key is the Monday of the Los Angeles week", () => {
    expect(weekKey(NOW)).toBe("2026-10-05") // Sunday 2026-10-11 belongs to the week of Monday 10-05
    expect(weekKey(Date.parse("2026-10-12T15:05:00Z"))).toBe("2026-10-12")
  })

  it("is Monday 08:00-08:59 in Los Angeles, across DST", () => {
    expect(isBriefHour(Date.parse("2026-10-12T15:05:00Z"))).toBe(true) // PDT
    expect(isBriefHour(Date.parse("2026-10-12T16:05:00Z"))).toBe(false)
    expect(isBriefHour(Date.parse("2026-12-07T16:05:00Z"))).toBe(true) // PST
    expect(isBriefHour(Date.parse("2026-10-13T15:05:00Z"))).toBe(false) // Tuesday
  })
})

describe("deterministic brief", () => {
  it("is built from the forecast numbers only", () => {
    const { summary, items } = forecast()
    const facts = buildBriefFacts(summary, items, NOW)
    expect(facts.reorder_now.items).toBe(1)
    expect(facts.reorder_now.top[0].product).toBe("Alpha Kush 3.5g")
    const text = renderDeterministicBrief(facts)
    expect(text).toContain("Reorder now: 1 item,")
    expect(text).toContain("Dead stock (no sale in 45 days): 1 item (1 never sold)")
    // Every number in the deterministic text is in the facts.
    expect(validateBriefNumbers(text, allowedNumbers(facts, ""))).toEqual({ ok: true, unknown: [], words: [] })
  })
})

describe("number validation", () => {
  it("canonicalises numbers (dates are not numbers)", () => {
    expect(numbersIn("Order 1,200 units at $3.50, 7.0 days, 2026-10-12")).toEqual(["1200", "3.5", "7"])
    // Full-width digits are normalised before comparing.
    expect(numbersIn("Order \uFF11\uFF12 units")).toEqual(["12"])
  })

  const check = (text: string, nums: string[], words: string[] = []) =>
    validateBriefNumbers(text, new Set(nums), new Set(words))

  it("rejects numbers that exist only as date parts", () => {
    // Facts carry the week "2026-10-05": 2026, 10 and 5 are not counts.
    const facts = buildBriefFacts(forecast().summary, forecast().items, NOW)
    const allowed = allowedNumbers(facts, "Buying brief, week of 2026-10-05.")
    expect(allowed.has("2026")).toBe(false)
    expect(allowed.has("date:2026-10-05")).toBe(true)
    expect(validateBriefNumbers("Week of 2026-10-05.", allowed).ok).toBe(true)
    expect(validateBriefNumbers("Week of 2026-10-06.", allowed).unknown).toEqual(["2026-10-06"])
    // A date part reused as a quantity is refused unless a real count has that value.
    expect(validateBriefNumbers("Order 2026 units.", allowed).unknown).toEqual(["2026"])
  })

  it("rejects signed numbers", () => {
    for (const text of ["Sales -5 this week.", "Up +5 this week.", "Down \u22125 units.", "Change (+5).", "Cost $-5."]) {
      expect(check(text, ["5"]).ok).toBe(false)
    }
    expect(check("Sales -5 this week.", ["5"]).unknown).toEqual(["-5"])
    // Hyphens inside words, ranges and bullets are not signs.
    expect(check("- 5 units left, 5-pack, week-5, 5-5 range.", ["5"]).ok).toBe(true)
    // Full-width signs are normalised to ASCII first, so they are signs too.
    expect(check("Sales \uFF0D5 this week.", ["5"]).ok).toBe(false)
  })

  it("rejects thousands-separator tricks", () => {
    expect(check("Order 1,2 units.", ["1", "2", "12"]).unknown).toEqual(["1,2"])
    expect(check("Order 12,34 units.", ["12", "34", "1234"]).ok).toBe(false)
    expect(check("Order 1,2345 units.", ["12345"]).ok).toBe(false)
    expect(check("Version 1.2.3.", ["1", "2", "3"]).ok).toBe(false)
    expect(check("Order 1,200 units.", ["1200"]).ok).toBe(true)
    expect(check("Order 1,200,000 units.", ["1200000"]).ok).toBe(true)
  })

  it("rejects fractions", () => {
    for (const text of ["Order \u00BD a case.", "Down 1/2.", "Order 3 \u00BE.", "About \u2153 left.", "Sold 1 / 2."]) {
      expect(check(text, ["1", "2", "3", "4"]).ok).toBe(false)
    }
  })

  it("compares full-width digits after normalising, and rejects other scripts' digits", () => {
    expect(check("Order \uFF12\uFF14 now.", ["24"]).ok).toBe(true)
    expect(check("Order \uFF12\uFF15 now.", ["24"]).unknown).toEqual(["25"])
    expect(check("Order \u0662\u0664 now.", ["24"]).ok).toBe(false)
    // A zero-width character cannot split a number past the check.
    expect(check("Order 2\u200B5 now.", ["2", "5"]).unknown).toEqual(["25"])
  })

  it("rejects number words including one and zero, full-width and zero-width tricks", () => {
    expect(check("Order one now.", []).words).toEqual(["one"])
    expect(check("There are zero left.", []).words).toEqual(["zero"])
    expect(check("Order \uFF4F\uFF4E\uFF45 now.", []).words).toEqual(["one"])
    expect(check("Order o\u200Bne now.", []).words).toEqual(["one"])
    expect(check("About a quarter of stock, twice the rate, a couple left.", []).words).toEqual(["quarter", "twice", "couple"])
    expect(check("Restock One Hit.", [], ["one"]).ok).toBe(true)
    expect(check("Anyone can order someone's stock.", []).ok).toBe(true)
  })

  it("rejects a hallucinated number", () => {
    const allowed = new Set(["24", "7", "4"])
    expect(validateBriefNumbers("Order 24 now: 4 days left, lead time 7 days.", allowed).ok).toBe(true)
    const bad = validateBriefNumbers("Order 24 now: 4 days left, lead time 7 days, sales up 35%.", allowed)
    expect(bad.ok).toBe(false)
    expect(bad.unknown).toEqual(["35"])
  })

  it("rejects spelled-out quantities unless the facts use the word", () => {
    expect(validateBriefNumbers("Order a dozen.", new Set()).words).toEqual(["dozen"])
    expect(validateBriefNumbers("Restock Double Up.", new Set(), new Set(["double"])).ok).toBe(true)
  })
})

describe("composeBrief", () => {
  it("without AI sends the deterministic version", async () => {
    const { summary, items } = forecast()
    const client = fakeClient("should not be called")
    const brief = await composeBrief(summary, items, NOW, { aiEnabled: false, client })
    expect(brief.source).toBe("deterministic")
    expect(brief.text).toBe(brief.deterministic_text)
    expect(brief.ai.status).toBe("disabled")
    expect(client.calls).toHaveLength(0)
  })

  it("uses the AI text when every number appears in the facts, with effort low and the copilot model", async () => {
    const { summary, items } = forecast()
    const facts = buildBriefFacts(summary, items, NOW)
    const top = facts.reorder_now.top[0]
    const text = `- Reorder ${top.product} now: ${top.days_left} days left, lead time ${top.lead_time_days} days, order ${top.order_qty}.\n- Dead stock: ${facts.dead_stock.items} items.`
    const client = fakeClient(text)
    const brief = await composeBrief(summary, items, NOW, { aiEnabled: true, client, model: "claude-opus-5-5" })
    expect(brief.source).toBe("ai")
    expect(brief.text).toBe(text)
    expect(brief.ai.status).toBe("used")
    const params = client.calls[0] as { model: string; output_config?: { effort: string }; max_tokens: number }
    expect(params.model).toBe("claude-opus-5-5")
    expect(params.output_config).toEqual({ effort: "low" })
  })

  it("falls back to the deterministic text when the AI invents a number", async () => {
    const { summary, items } = forecast()
    const client = fakeClient("- Reorder Alpha Kush 3.5g now: sales are up 340% this month, order 999.")
    const brief = await composeBrief(summary, items, NOW, { aiEnabled: true, client, model: "claude-opus-5-5" })
    expect(brief.source).toBe("deterministic")
    expect(brief.text).toBe(brief.deterministic_text)
    expect(brief.ai.status).toBe("rejected_numbers")
    expect(brief.ai.unknown_numbers).toEqual(expect.arrayContaining(["340", "999"]))
  })

  it("falls back on refusal, max_tokens, an empty reply and API errors", async () => {
    const { summary, items } = forecast()
    for (const [client, status] of [
      [fakeClient("", "refusal"), "refusal"],
      [fakeClient("- partial", "max_tokens"), "max_tokens"],
      [fakeClient(""), "empty"],
    ] as const) {
      const brief = await composeBrief(summary, items, NOW, { aiEnabled: true, client, model: "claude-opus-5-5" })
      expect([brief.source, brief.ai.status]).toEqual(["deterministic", status])
    }
    const failing = {
      messages: {
        create: async () => {
          throw new Anthropic.RateLimitError(429, undefined, "rate limited", new Headers())
        },
      },
    } as unknown as BriefClient
    const brief = await composeBrief(summary, items, NOW, { aiEnabled: true, client: failing, model: "claude-opus-5-5" })
    expect(brief.source).toBe("deterministic")
    expect(brief.ai).toMatchObject({ status: "error", error: "rate_limited" })
  })

  it("does not send effort to models without it", async () => {
    const { summary, items } = forecast()
    const client = fakeClient("")
    await composeBrief(summary, items, NOW, { aiEnabled: true, client, model: "claude-haiku-4-5" })
    expect((client.calls[0] as { output_config?: unknown }).output_config).toBeUndefined()
  })
})

it("labels grams and keeps them separate from packs in the buying brief", () => {
  const result = forecast()
  const base = result.items.find((i) => i.needs_reorder)!
  const items = [
    { ...base, unit_label: "g", suggested_qty: 448, available: 448 },
    { ...base, inventory_item_id: "pack", product_title: "Pack stock", unit_label: "units", suggested_qty: 6, available: 6 },
  ]
  const facts = buildBriefFacts(result.summary, items, NOW)
  expect(facts.reorder_now).not.toHaveProperty("units")
  expect(facts.by_supplier[0]).not.toHaveProperty("units")
  const text = renderDeterministicBrief(facts)
  expect(text).toContain("448 g")
  expect(text).toContain("6 units")
  expect(text).not.toContain("454 units")
})
