import {
  budgetState,
  checkLimits,
  DEFAULT_MONTHLY_BUDGET_USD,
  MAX_CONCURRENT_PER_ADMIN,
  monthlyBudgetUsd,
  RATE_LIMIT_PER_HOUR,
  reservationUsd,
  STALE_RUNNING_MS,
  type LogRow,
} from "../budget"
import { estimatePdfPages, checkCoaFile, MAX_IMAGE_BYTES, MAX_PDF_BYTES } from "../file-type"
import { costOf, priceFor, PRICE_TABLE } from "../pricing"
import { AI_CALL_POLICY, worstCaseMs } from "../../client"
import { NOW } from "./fixtures"

const row = (overrides: Partial<LogRow> = {}): LogRow => ({
  status: "succeeded",
  cost_usd: 0.2,
  reserved_usd: 0,
  created_by: "user_a",
  created_at: new Date(NOW.getTime() - 2 * 60 * 60 * 1000),
  ...overrides,
})

describe("monthly budget", () => {
  it("defaults to $50 and reads AI_MONTHLY_BUDGET_USD", () => {
    expect(monthlyBudgetUsd({})).toBe(DEFAULT_MONTHLY_BUDGET_USD)
    expect(monthlyBudgetUsd({ AI_MONTHLY_BUDGET_USD: "12.5" })).toBe(12.5)
    expect(monthlyBudgetUsd({ AI_MONTHLY_BUDGET_USD: "0" })).toBe(0)
    expect(monthlyBudgetUsd({ AI_MONTHLY_BUDGET_USD: "lots" })).toBe(50)
    expect(monthlyBudgetUsd({ AI_MONTHLY_BUDGET_USD: "-3" })).toBe(50)
  })

  it("counts this calendar month only, plus live reservations", () => {
    const rows = [
      row({ cost_usd: 10 }),
      row({ cost_usd: 99, created_at: new Date("2026-09-30T23:59:00Z") }),
      row({ status: "running", cost_usd: 0, reserved_usd: 0.5, created_at: new Date(NOW.getTime() - 60_000) }),
      // A crashed read: its reservation no longer counts.
      row({ status: "running", cost_usd: 0, reserved_usd: 0.5, created_at: new Date(NOW.getTime() - STALE_RUNNING_MS - 1) }),
    ]
    expect(budgetState(rows, NOW, 50)).toEqual({ limit_usd: 50, spent_usd: 10, reserved_usd: 0.5, remaining_usd: 39.5, month: "2026-10" })
  })

  it("blocks a read that would pass the cap", () => {
    const rows = [row({ cost_usd: 49.6, created_by: "someone_else" })]
    const blocked = checkLimits({ rows, actor_id: "user_a", now: NOW, limit_usd: 50, reservation_usd: 0.5 })
    expect(blocked).toMatchObject({ ok: false, code: "budget_exceeded" })
    const allowed = checkLimits({ rows, actor_id: "user_a", now: NOW, limit_usd: 50, reservation_usd: 0.3 })
    expect(allowed.ok).toBe(true)
  })

  it("a budget of 0 turns the reader off", () => {
    expect(checkLimits({ rows: [], actor_id: "a", now: NOW, limit_usd: 0, reservation_usd: 0.01 })).toMatchObject({
      ok: false,
      code: "budget_exceeded",
    })
  })
})

describe("per-admin limits", () => {
  it("limits reads per rolling hour per admin", () => {
    const recent = Array.from({ length: RATE_LIMIT_PER_HOUR }, () => row({ created_at: new Date(NOW.getTime() - 10 * 60 * 1000), cost_usd: 0 }))
    expect(checkLimits({ rows: recent, actor_id: "user_a", now: NOW, limit_usd: 50, reservation_usd: 0.1 })).toMatchObject({ ok: false, code: "rate_limited" })
    // Another admin is not affected.
    expect(checkLimits({ rows: recent, actor_id: "user_b", now: NOW, limit_usd: 50, reservation_usd: 0.1 }).ok).toBe(true)
  })

  it("limits reads in flight per admin", () => {
    const running = Array.from({ length: MAX_CONCURRENT_PER_ADMIN }, () =>
      row({ status: "running", created_at: new Date(NOW.getTime() - 30_000), cost_usd: 0, reserved_usd: 0.4 })
    )
    expect(checkLimits({ rows: running, actor_id: "user_a", now: NOW, limit_usd: 50, reservation_usd: 0.1 })).toMatchObject({ ok: false, code: "too_many_running" })
  })
})

describe("prices and reservations", () => {
  it("keeps the price table in one dated constant with the default model", () => {
    expect(PRICE_TABLE.as_of).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(priceFor("claude-opus-5-5")).toEqual({ price: { input: 4, output: 20, cache_write: 5, cache_read: 0.2 }, known: true })
  })

  it("prices Claude Haiku 4.5 at its own rates, not the most expensive known ones", () => {
    expect(priceFor("claude-haiku-4-5")).toEqual({ price: { input: 1, output: 5, cache_write: 1.25, cache_read: 0.1 }, known: true })
    // The dated snapshot id shares the alias price.
    expect(priceFor("claude-haiku-4-5-20251001").known).toBe(true)
    expect(
      costOf({ model: "claude-haiku-4-5", input_tokens: 1_000_000, output_tokens: 1_000_000, cache_creation_input_tokens: 1_000_000, cache_read_input_tokens: 1_000_000 })
    ).toBe(1 + 5 + 1.25 + 0.1)
  })

  it("prices an unknown model at the most expensive known rates", () => {
    const unknown = priceFor("claude-something-new")
    expect(unknown.known).toBe(false)
    expect(unknown.price.output).toBe(50)
  })

  it("computes cost from every token class", () => {
    expect(
      costOf({ model: "claude-opus-5-5", input_tokens: 1_000_000, output_tokens: 1_000_000, cache_creation_input_tokens: 1_000_000, cache_read_input_tokens: 1_000_000 })
    ).toBe(4 + 20 + 5 + 0.2)
  })

  it("reserves the worst case: whole document plus max_tokens of output", () => {
    // 2,500 + 3 x 4,000 input tokens at $5 (cache-write rate) + 20,000 output at $20
    expect(reservationUsd("claude-opus-5-5", "pdf", 3)).toBeCloseTo((14_500 * 5 + 20_000 * 20) / 1e6, 6)
  })
})

describe("file checks", () => {
  it("accepts PDFs and images by their bytes, not their name", () => {
    expect(checkCoaFile(Buffer.from("%PDF-1.7 ..."))).toMatchObject({ ok: true, kind: "pdf" })
    expect(checkCoaFile(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0]))).toMatchObject({ ok: true, media_type: "image/jpeg" })
    expect(checkCoaFile(Buffer.from("hello"))).toMatchObject({ ok: false, code: "unsupported_type" })
    expect(checkCoaFile(Buffer.alloc(0))).toMatchObject({ ok: false, code: "empty_file" })
  })

  it("enforces the size limits", () => {
    const bigPdf = Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(MAX_PDF_BYTES)])
    expect(checkCoaFile(bigPdf)).toMatchObject({ ok: false, code: "file_too_large" })
    const bigPng = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(MAX_IMAGE_BYTES)])
    expect(checkCoaFile(bigPng)).toMatchObject({ ok: false, code: "file_too_large" })
  })

  it("keeps the stale-row window longer than any call can run (timeout x attempts + backoff)", () => {
    expect(STALE_RUNNING_MS).toBeGreaterThan(worstCaseMs(["coa"]))
    expect(STALE_RUNNING_MS).toBeGreaterThan(worstCaseMs(["listing_extract", "listing_write"]))
    expect(STALE_RUNNING_MS).toBeGreaterThan(worstCaseMs(["listing_scan", "listing_scan"]))
    for (const p of Object.values(AI_CALL_POLICY)) {
      expect(p.deadline_ms).toBeGreaterThanOrEqual(p.timeout_ms * (p.max_retries + 1))
      expect(p.max_retries).toBeLessThanOrEqual(1)
    }
  })

  it("estimates PDF pages for the reservation", () => {
    const pdf = Buffer.from("%PDF-1.7 << /Type /Pages /Count 2 >> << /Type /Page >> << /Type/Page >>")
    expect(estimatePdfPages(pdf)).toBe(2)
    expect(estimatePdfPages(Buffer.from("%PDF-1.7 compressed"))).toBe(1)
  })
})
