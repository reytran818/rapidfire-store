import { z } from "@medusajs/framework/zod"

export const AddBundleSchema = z.object({
  deal_id: z.string().min(1).max(100),
  variation_index: z.number().int().min(0).max(10),
  selections: z
    .array(
      z.object({
        product_id: z.string().min(1).max(100),
        quantity: z.number().int().min(1).max(50),
      })
    )
    .min(1)
    .max(60),
})

export type AddBundleBody = z.infer<typeof AddBundleSchema>
