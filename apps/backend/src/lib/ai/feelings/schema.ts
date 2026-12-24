import { z } from "@medusajs/framework/zod"
import { EFFECT_VOCABULARY } from "../../lab-data/vocab"

// Fail closed when the shared vocabulary grows: new terms need review here.
const REVIEWED = new Set(["relaxed", "calm", "happy", "euphoric", "uplifted", "energetic", "creative", "focused", "motivated", "social", "talkative", "giggly", "sleepy", "sedated", "hungry", "tingly", "body_high", "head_high", "couch_lock"])
export const DENIED_FEELINGS = ["aroused", "pain", "anxiety", "insomnia", "stress", "depression", "nausea", "appetite", "medical", "health", "treatment", "therapeutic", "relief", "libido", "sexual", "wellness"] as const
export const ALLOWED_FEELINGS = EFFECT_VOCABULARY.filter((term) => REVIEWED.has(term) && !(DENIED_FEELINGS as readonly string[]).includes(term))
export const FeelingsOutputSchema = z.strictObject({ terms: z.array(z.string().max(80)).max(20) })
export const FeelingsInputSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  strain_type: z.enum(["sativa", "indica", "hybrid", "cbd"]).nullable(),
  brand: z.string().trim().max(200).nullable(),
  category: z.string().trim().max(200).nullable(),
  lineage: z.string().trim().max(300).nullable(),
  subcategory: z.string().trim().max(200).nullable(),
})
export type FeelingsInput = z.infer<typeof FeelingsInputSchema>
export type FeelingsSuggestion = { terms: string[]; model: string; suggested_at: string }
