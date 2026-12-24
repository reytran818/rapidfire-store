import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http"
import { setCartAgeVerificationWorkflow } from "../../../../../workflows/set-cart-age-verification"
import type { AgeVerificationBody } from "./validators"

export async function POST(
  req: AuthenticatedMedusaRequest<AgeVerificationBody>,
  res: MedusaResponse
) {
  const { result } = await setCartAgeVerificationWorkflow(req.scope).run({
    input: {
      cart_id: req.params.id,
      date_of_birth: req.validatedBody.date_of_birth,
      attested: req.validatedBody.attested,
    },
  })
  res.json({ age_verification: result })
}
