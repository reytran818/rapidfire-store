import type { JSX, ReactNode } from "react"
export declare function OctoPayCheckoutButton(props: {
  cartId: string
  disabled?: boolean
  requireReview?: boolean
  messages?: Record<string, string>
  children?: ReactNode
}): JSX.Element
export declare function OctoPayReturn(props: { checkoutHref?: string; onReady?: (orderId: string) => void }): JSX.Element
