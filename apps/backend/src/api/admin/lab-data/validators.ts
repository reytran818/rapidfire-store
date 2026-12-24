import { z } from "@medusajs/framework/zod"
import { LAB_FIELDS } from "../../../lib/lab-data/types"

// Shape only. Domain rules (ranges, units, vocabulary, dates) live in
// src/lib/lab-data/validate.ts and run inside the workflow.
const cell = z.union([z.string(), z.number(), z.null(), z.array(z.string())])

export const LabFieldsBodySchema = z.strictObject(
  Object.fromEntries(LAB_FIELDS.map((field) => [field, cell.optional()])) as Record<
    (typeof LAB_FIELDS)[number],
    z.ZodOptional<typeof cell>
  >
).extend({
  effects_source: z.enum(["staff", "ai_suggested"]).optional(),
  effects_generation_id: z.string().min(1).max(200).optional(),
})

export const ListProductsQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  // Exact product handle: loads only that product instead of the whole catalog.
  handle: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, "handle: letters, numbers, - and _ only").max(200).optional(),
  category: z.string().trim().max(200).optional(),
  missing: z.enum(["thc", "effects", "terpenes", "coa"]).optional(),
  status: z.enum(["published", "draft", "proposed", "rejected", "all"]).optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(50),
})

export const TemplateQuerySchema = z.object({
  prefill: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  category: z.string().trim().max(200).optional(),
  missing: z.enum(["thc", "effects", "terpenes", "coa"]).optional(),
})

export const PreviewBodySchema = z.object({
  file_name: z.string().trim().min(1).max(200),
  content: z.string().min(1),
  encoding: z.enum(["plain", "base64", "gzip+base64"]).default("plain"),
})

export const ApplyBodySchema = z.object({
  import_id: z.string().min(1).max(100),
  // The row numbers (as shown in the preview) the reviewer kept.
  rows: z.array(z.number().int().positive()).max(5000),
})

export const HistoryQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(20),
})
