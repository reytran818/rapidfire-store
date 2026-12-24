// Shown above the bag when a reminder link could not restore a cart (?recovery=ordered|invalid, set by
// app/[countryCode]/(main)/cart/recover/route.ts). Nothing else about the link is shown.
export default function RecoveryNotice({ reason }: { reason: string | undefined }) {
  if (reason !== "ordered" && reason !== "invalid" && reason !== "signin") {
    return null
  }
  return (
    <p
      role="status"
      className="mx-auto mb-4 w-full max-w-content rounded-btn border border-hairline bg-panel px-4 py-3 text-small-regular"
      data-testid="recovery-notice"
    >
      {reason === "ordered"
        ? "That cart was already ordered, so it cannot be opened again. Your order is in your account."
        : reason === "signin"
          ? "That cart belongs to an account. Sign in to it, then open the link in the email again."
          : "That link has expired or is not valid. Your current cart is shown below."}
    </p>
  )
}
