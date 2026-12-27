import ItemsTemplate from "./items"
import Summary from "./summary"
import EmptyCartMessage from "../components/empty-cart-message"
import EmptyCartGate from "../components/empty-cart-message/gate"
import SignInPrompt from "../components/sign-in-prompt"
import { HttpTypes } from "@medusajs/types"
import { TrackViewCart } from "@modules/tracking/commerce-trackers"
import ShippingPriceNudge from "@modules/shipping/components/free-shipping-price-nudge"
import { CartUpdatingProvider, CartUpdatingRegion } from "@modules/cart/components/cart-updating"

const CartTemplate = ({
  cart,
  customer,
  shippingOptions = [],
}: {
  cart: HttpTypes.StoreCart | null
  customer: HttpTypes.StoreCustomer | null
  shippingOptions?: HttpTypes.StoreCartShippingOption[]
}) => {
  return (
    <div className="rf-cart-page py-6 desktop:py-12">
      <div className="content-container" data-testid="cart-container">
        {cart?.items?.length ? (
          <CartUpdatingProvider>
          <div className="grid grid-cols-1 desktop:grid-cols-[minmax(0,1fr)_360px] gap-4 desktop:gap-12">
            <div className="flex min-w-0 flex-col gap-4 desktop:gap-6">
              <TrackViewCart cart={cart} />
              <ItemsTemplate cart={cart} />
              <CartUpdatingRegion label={false}>
                <ShippingPriceNudge cart={cart} shippingOptions={shippingOptions} />
              </CartUpdatingRegion>
              {/* Optional and after the items: a guest ready to pay sees the cart first. */}
              {!customer && <SignInPrompt />}
            </div>
            <div className="relative">
              <div className="flex flex-col gap-8 desktop:sticky desktop:top-[var(--rf-header-measured,var(--rf-header-h))]">
                {cart && cart.region && (
                  <>
                    <div className="rf-cart-summary">
                      <CartUpdatingRegion>
                        <Summary cart={cart} />
                      </CartUpdatingRegion>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
          </CartUpdatingProvider>
        ) : (
          <div>
            <EmptyCartGate>
              <EmptyCartMessage />
            </EmptyCartGate>
          </div>
        )}
      </div>
    </div>
  )
}

export default CartTemplate
