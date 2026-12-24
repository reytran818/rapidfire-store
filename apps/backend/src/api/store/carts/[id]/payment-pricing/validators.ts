import { z } from "@medusajs/framework/zod"

// provider_id null = no payment method chosen yet: clears any payment-method price line.
export const PaymentPricingSchema = z.object({
  provider_id: z.string().min(1).max(100).nullable(),
})

export type PaymentPricingBody = z.infer<typeof PaymentPricingSchema>
