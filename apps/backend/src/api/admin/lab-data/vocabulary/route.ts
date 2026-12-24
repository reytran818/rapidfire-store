import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { EFFECT_VOCABULARY, TERPENE_VOCABULARY } from "../../../../lib/lab-data/vocab"
import { STRAIN_TYPES } from "../../../../lib/lab-data/types"

// GET /admin/lab-data/vocabulary: suggestions for the admin forms.
export async function GET(_req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  res.json({
    effects: EFFECT_VOCABULARY,
    terpenes: TERPENE_VOCABULARY,
    strain_types: STRAIN_TYPES,
  })
}
