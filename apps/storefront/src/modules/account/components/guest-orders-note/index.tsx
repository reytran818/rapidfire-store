import LocalizedClientLink from "@modules/common/components/localized-client-link"

/**
 * Shown with an empty order list. Orders placed as a guest are never attached to an account by email (an email is
 * not verified here), so a shopper who signs up after a guest order sees none: say so, and where to look.
 */
export default function GuestOrdersNote({ onOrdersPage = false }: { onOrdersPage?: boolean }) {
  return (
    <p className="text-note text-fg-muted" data-testid="guest-orders-note">
      Ordered as a guest? Using the same email won’t link that order.{" "}
      {onOrdersPage ? (
        "Enter the order ID under Order transfers below."
      ) : (
        <>
          Open{" "}
          <LocalizedClientLink href="/account/orders" className="underline underline-offset-2">
            Orders
          </LocalizedClientLink>{" "}
          and look for Order transfers.
        </>
      )}
    </p>
  )
}
