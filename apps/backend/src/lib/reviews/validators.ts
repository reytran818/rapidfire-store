import { z } from "@medusajs/framework/zod"

export const CreateReviewSchema = z
  .object({
    product_id: z.string().min(1).max(100),
    rating: z.union([z.number(), z.string()]),
    title: z.string().max(400).nullable().optional(),
    body: z.string().max(6000),
    // Post as "Verified customer" instead of first name + last initial.
    anonymous: z.boolean().optional(),
  })
  .strict()

export const ReportReviewSchema = z
  .object({
    reason: z.enum(["health_claim", "offensive", "spam", "personal_info", "other"]).optional(),
  })
  .strict()

export const AdminReviewActionSchema = z
  .object({
    action: z.enum(["approve", "reject", "unpublish"]).optional(),
    title: z.string().max(400).nullable().optional(),
    body: z.string().max(6000).optional(),
    staff_note: z.string().max(1000).nullable().optional(),
    acknowledge_flags: z.boolean().optional(),
  })
  .strict()

export const TestimonialSchema = z
  .object({
    quote: z.string().trim().min(10).max(400),
    author_name: z.string().trim().min(1).max(40),
    source_review_id: z.string().max(100).nullable().optional(),
    consent_confirmed: z.boolean().optional(),
    published: z.boolean().optional(),
    sort_order: z.number().int().min(0).max(10000).optional(),
  })
  .strict()

export const TestimonialPatchSchema = TestimonialSchema.partial().strict()
