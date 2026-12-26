import { z } from "@medusajs/framework/zod"

export const AgeVerificationSchema = z.object({
  attested: z.literal(true, {
    message: "attested must be true",
  }),
})

export type AgeVerificationBody = z.infer<typeof AgeVerificationSchema>
