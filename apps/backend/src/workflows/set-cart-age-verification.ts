import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { MedusaError, Modules } from "@medusajs/framework/utils"
import { assertLegalAge, createAgeVerification } from "../lib/age-verification"

export type SetCartAgeVerificationInput = {
  cart_id: string
  date_of_birth: string
  attested: boolean
}

const verifyAge = createStep(
  "verify-age",
  async (input: { cart_id: string; date_of_birth: string; attested: boolean }) => {
    if (input.attested !== true) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "Age attestation is required"
      )
    }
    assertLegalAge(input.date_of_birth)
    // Signed with a server secret and bound to the cart, so a record written
    // straight into cart metadata does not pass the validate hook.
    return new StepResponse(
      createAgeVerification(input.cart_id, input.date_of_birth)
    )
  }
)

const storeAgeVerification = createStep(
  "store-age-verification",
  async (
    input: { cart_id: string; age_verification: Record<string, unknown> },
    { container }
  ) => {
    const cartModule = container.resolve(Modules.CART)
    const cart = await cartModule.retrieveCart(input.cart_id, {
      select: ["id", "metadata", "completed_at"],
    })
    if (cart.completed_at) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "Cart is already completed"
      )
    }
    const previous = cart.metadata ?? {}
    await cartModule.updateCarts(cart.id, {
      metadata: { ...previous, age_verification: input.age_verification },
    })
    return new StepResponse(input.age_verification, {
      cart_id: cart.id,
      previous,
    })
  },
  async (rollback, { container }) => {
    if (!rollback) {
      return
    }
    await container
      .resolve(Modules.CART)
      .updateCarts(rollback.cart_id, { metadata: rollback.previous })
  }
)

// Validates the buyer is 21+ (today in America/Los_Angeles) and records an
// HMAC-signed attestation on cart.metadata.age_verification. The completeCartWorkflow
// validate hook (src/workflows/hooks/validate-age.ts) enforces it at checkout.
export const setCartAgeVerificationWorkflow = createWorkflow(
  "set-cart-age-verification",
  (input: SetCartAgeVerificationInput) => {
    const verified = verifyAge({
      cart_id: input.cart_id,
      date_of_birth: input.date_of_birth,
      attested: input.attested,
    })
    const stored = storeAgeVerification({
      cart_id: input.cart_id,
      age_verification: verified,
    })
    return new WorkflowResponse(stored)
  }
)
