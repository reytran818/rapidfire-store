"use client"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { transferCart } from "@lib/bag/actions"
import { ExclamationCircleSolid } from "@medusajs/icons"
import { Button } from "@modules/common/components/ui"
import { useState } from "react"
// Rendered by ./gate only when the shell reports a signed-in customer with a bag that never got transferred.
function CartMismatchBanner() {
  const [isPending, setIsPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [actionText, setActionText] = useState("Run transfer again")

  const requests = useRequestGeneration([])
  const handleSubmit = async () => {
    const current = requests.begin()
    setIsPending(true)
    setActionText("Transferring..")
    setError(null)

    try {
      const result = await transferCart()
      if (!current()) return
      if (result && !result.ok) setError(result.message)
    } catch {
      if (!current()) return
      setError("We could not transfer your cart. Please try again.")
    } finally {
      if (current()) {
        setActionText("Run transfer again")
        setIsPending(false)
      }
    }
  }

  return (
    <div className="flex items-center justify-center small:p-4 p-2 text-center bg-panel-raised small:gap-2 gap-1 text-sm mt-2 text-danger">
      <div className="flex flex-col small:flex-row small:gap-2 gap-1 items-center">
        <span className="flex items-center gap-1">
          <ExclamationCircleSolid className="inline" />
          Something went wrong when we tried to transfer your cart
        </span>

        <span>·</span>

        <Button
          variant="transparent"
          className="hover:bg-transparent active:bg-transparent focus:bg-transparent disabled:text-fg-muted text-fg p-0 bg-transparent"
          size="medium"
          disabled={isPending}
          onClick={handleSubmit}
        >
          {actionText}
        </Button>
        <span role="alert" className="text-danger">{error}</span>
      </div>
    </div>
  )
}

export default CartMismatchBanner
