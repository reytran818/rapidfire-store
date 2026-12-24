/**
 * A signed-in shopper's bag can exist before the cart knows the customer. The server never links a cart on a read, so
 * the control asks the core cart transfer once per cart (through the shared cart action queue) and then reads again.
 * A signed-in shopper is never shown "Sign in".
 */
export function shouldClaimCart(input: {
  signedIn: boolean
  cartCustomerId: string | null | undefined
  stateSignedIn: boolean
  alreadyTried: boolean
}): boolean {
  return input.signedIn && !input.cartCustomerId && !input.stateSignedIn && !input.alreadyTried
}
