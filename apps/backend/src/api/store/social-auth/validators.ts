import { z } from "@medusajs/framework/zod"

export const SocialLinkSchema = z.object({
  auth_identity_id: z.string().min(1).max(100),
  code: z.string().min(16).max(200),
})

export type SocialLinkBody = z.infer<typeof SocialLinkSchema>

export const SocialCompleteSchema = z.object({
  intent: z.enum(["sign_in", "connect"]).optional(),
})

export type SocialCompleteBody = z.infer<typeof SocialCompleteSchema>
