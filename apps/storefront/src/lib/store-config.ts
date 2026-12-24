/**
 * Storefront copy and numbers that the client or their lawyer will change.
 * Keep them here, not inside components.
 */

/**
 * Minimum order subtotal (store currency, major units). 0 disables it. When
 * set, the bag shows "Add to meet the order minimum" and holds back checkout.
 * Configure with NEXT_PUBLIC_ORDER_MINIMUM.
 */
export const ORDER_MINIMUM = Math.max(
  0,
  Number(process.env.NEXT_PUBLIC_ORDER_MINIMUM ?? 0) || 0
)

/**
 * PLACEHOLDER: standard California Prop 65 cannabis wording, shown in the bag.
 * The client's lawyer must review and replace this text before launch.
 */
export const COMPLIANCE_NOTICE = {
  heading: "Warning",
  body: "Consuming cannabis products can expose you to chemicals including marijuana smoke, which is known to the State of California to cause cancer, and delta-9-THC, which is known to the State of California to cause birth defects or other reproductive harm. For more information go to www.P65Warnings.ca.gov.",
}
