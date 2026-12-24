import { z } from "@medusajs/framework/zod"

export const AgeVerificationSchema = z.object({
  date_of_birth: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "date_of_birth must be YYYY-MM-DD"),
  attested: z.literal(true, {
    message: "attested must be true",
  }),
})

export type AgeVerificationBody = z.infer<typeof AgeVerificationSchema>
