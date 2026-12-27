import LocalizedClientLink from "@modules/common/components/localized-client-link"

/**
 * Shown with an empty order list. Orders placed as a guest are never attached to an account by email (an email is
 * not verified here), so a shopper who signs up after a guest order sees none: say so, and where to look.
 */
export default function GuestOrdersNote({ onOrdersPage = false }: { onOrdersPage?: boolean }) {
  return (
    <p className="text-note text-fg-muted" data-testid="guest-orders-note">
      Guest orders don’t appear automatically, even with the same email.{" "}
      {onOrdersPage ? (
        "Use Order transfers below to link a guest order."
      ) : (
        <>
          Open{" "}
          <LocalizedClientLink href="/account/orders" className="underline underline-offset-2">
            Orders
          </LocalizedClientLink>{" "}
          to find Order transfers.
        </>
      )}
    </p>
  )
}
