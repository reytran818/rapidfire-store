import { z } from "@medusajs/framework/zod"
import { CostInputError, microToCents, parseDollarsToMicro, toSafeNumber } from "./micro"

// Request bodies for the staff cost routes. Dollars come in as text or numbers and leave as exact micro-cents.

export const dollars = z.union([z.string().trim().min(1).max(24), z.number()]).transform((value, ctx) => {
  try {
    return toSafeNumber(parseDollarsToMicro(value))
  } catch (e) {
    ctx.addIssue({ code: "custom", message: e instanceof CostInputError ? e.message : "Enter a dollar amount." })
    return z.NEVER
  }
})

const dollarsToCents = dollars.transform((micro) => microToCents(micro))

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-10-17.").refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), "Not a real date.")

export const MaterialBody = z.object({ name: z.string().trim().min(1).max(80), cost: dollars.nullable().optional(), active: z.boolean().optional() }).strict()
export const MaterialPatch = MaterialBody.partial().strict()

export const SizeProfileBody = z
  .object({
    mode: z.enum(["prepackaged", "in_house"]),
    bulk_inventory_item_id: z.string().trim().min(1).max(100).nullable().optional(),
    // Grams of bulk per finished unit (multiples of 0.5 g: stock is counted in half-grams).
    bulk_grams_per_unit: z.number().positive().max(10_000).nullable().optional(),
    labour: dollars.nullable().optional(),
    materials: z.array(z.object({ material_id: z.string().trim().min(1).max(100), quantity: z.number().positive().max(1000) }).strict()).max(20).default([]),
  })
  .strict()
  .refine((v) => v.bulk_grams_per_unit == null || Number.isInteger(v.bulk_grams_per_unit * 2), { message: "Grams per unit must be a multiple of 0.5." })

export const DeliveryRuleBody = z.object({ area: z.string().trim().max(80).nullable().optional(), option_id: z.string().trim().max(100).nullable().optional(), cost: dollarsToCents }).strict()
export const DeliveryOverrideBody = z.object({ cost: dollarsToCents.nullable() }).strict()

export const OperatingBody = z
  .object({
    kind: z.enum(["va", "other"]),
    name: z.string().trim().min(1).max(100),
    basis: z.enum(["monthly", "weekly", "hourly", "yearly", "daily", "percent_of_sales"]),
    // Dollars per period; for percent_of_sales a percentage such as 2.9.
    amount: z.union([z.string().trim().min(1).max(24), z.number()]),
    hours_per_week: z.number().positive().max(168).nullable().optional(),
    start_date: day,
    end_date: day.nullable().optional(),
    note: z.string().trim().max(300).nullable().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.basis === "hourly" && !v.hours_per_week) ctx.addIssue({ code: "custom", path: ["hours_per_week"], message: "Hourly pay needs hours per week." })
    if (v.end_date && v.end_date < v.start_date) ctx.addIssue({ code: "custom", path: ["end_date"], message: "The end date is before the start date." })
    if (v.basis === "percent_of_sales" && v.kind === "va") ctx.addIssue({ code: "custom", path: ["basis"], message: "A person is paid per month, week, hour, year or day, not as a percentage of sales." })
  })

/** The stored amount: micro-cents per period, or basis points for percent_of_sales. */
export function operatingAmount(basis: string, amount: string | number): number {
  if (basis === "percent_of_sales") {
    const text = String(amount).trim().replace(/%$/, "")
    if (!/^\d{1,3}(\.\d{1,2})?$/.test(text) || Number(text) > 100) throw new CostInputError("Enter a percentage between 0 and 100 with at most 2 decimals.")
    return Math.round(Number(text) * 100)
  }
  return toSafeNumber(parseDollarsToMicro(amount))
}

export const MakeUnitsBody = z
  .object({
    /** One id per press of the button: sending it again returns the same run instead of making the units twice. */
    request_id: z.string().trim().regex(/^[A-Za-z0-9_-]{8,64}$/).optional(),
    /** The pack pool's inventory item (receives the finished units). */
    pool_inventory_item_id: z.string().trim().min(1).max(100),
    bulk_inventory_item_id: z.string().trim().min(1).max(100),
    quantity: z.number().int().positive().max(100_000),
    bulk_grams_per_unit: z.number().positive().max(10_000),
    materials: z.array(z.object({ material_id: z.string().trim().min(1).max(100), quantity: z.number().positive().max(1000) }).strict()).max(20).default([]),
    labour: dollars.nullable().optional(),
    note: z.string().trim().max(300).nullable().optional(),
  })
  .strict()
  .refine((v) => Number.isInteger(v.bulk_grams_per_unit * 2), { message: "Grams per unit must be a multiple of 0.5." })
