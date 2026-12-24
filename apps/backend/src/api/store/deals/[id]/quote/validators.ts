import { z } from "@medusajs/framework/zod"

export const SelectionSchema = z.object({
  product_id: z.string().min(1).max(100),
  quantity: z.number().int().min(1).max(50),
})

export const QuoteSchema = z.object({
  variation_index: z.number().int().min(0).max(10),
  selections: z.array(SelectionSchema).min(1).max(60),
})

export type QuoteBody = z.infer<typeof QuoteSchema>
