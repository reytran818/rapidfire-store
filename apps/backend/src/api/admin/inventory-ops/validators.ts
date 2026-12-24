import { z } from "@medusajs/framework/zod"

export const RestockPreviewSchema = z.object({
  file_name: z.string().trim().min(1).max(200),
  content: z.string().min(1),
  encoding: z.enum(["plain", "base64", "gzip+base64"]).default("plain"),
  mode: z.enum(["set", "add", "remove"]).default("add"),
})

export const RestockApplySchema = z.object({
  import_id: z.string().min(1).max(100),
  rows: z.array(z.number().int().positive()).min(1).max(5000),
})

export const HistoryQuerySchema = z.object({
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(20),
})
