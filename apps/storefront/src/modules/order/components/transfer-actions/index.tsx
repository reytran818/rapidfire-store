"use client"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { acceptTransferRequest, declineTransferRequest } from "@lib/data/orders"
import { Button, Text } from "@modules/common/components/ui"
import { useEffect, useState } from "react"

type TransferStatus = "pending" | "success" | "error"

const TransferActions = ({ id, token }: { id: string; token: string }) => {
  const [pending, setPending] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [status, setStatus] = useState<{
    accept: TransferStatus | null
    decline: TransferStatus | null
  } | null>({
    accept: null,
    decline: null,
  })

  const requests = useRequestGeneration([id, token])
  useEffect(() => { setPending(false) }, [id, token])
  const acceptTransfer = async () => {
    const current = requests.begin()
    setPending(true)
    setStatus({ accept: "pending", decline: null })
    setErrorMessage(null)

    try {
      const { success, error } = await acceptTransferRequest(id, token)
      if (!current()) return

      if (error) setErrorMessage(error)
      setStatus({ accept: success ? "success" : "error", decline: null })
    } catch {
      if (!current()) return
      setErrorMessage("We could not update that transfer. Please try again.")
      setStatus({ accept: null, decline: null })
    } finally {
      if (current()) setPending(false)
    }
  }

  const declineTransfer = async () => {
    const current = requests.begin()
    setPending(true)
    setStatus({ accept: null, decline: "pending" })
    setErrorMessage(null)

    try {
      const { success, error } = await declineTransferRequest(id, token)
      if (!current()) return

      if (error) setErrorMessage(error)
      setStatus({ accept: null, decline: success ? "success" : "error" })
    } catch {
      if (!current()) return
      setErrorMessage("We could not update that transfer. Please try again.")
      setStatus({ accept: null, decline: null })
    } finally {
      if (current()) setPending(false)
    }
  }

  return (
    <div className="flex flex-col gap-y-4">
      {status?.accept === "success" && (
        <Text className="text-fg">
          Order transferred successfully!
        </Text>
      )}
      {status?.decline === "success" && (
        <Text className="text-fg">
          Order transfer declined successfully!
        </Text>
      )}
      {status?.accept !== "success" && status?.decline !== "success" && (
        <div className="grid gap-3 small:grid-cols-2">
          <Button
            size="large"
            onClick={acceptTransfer}
            isLoading={status?.accept === "pending"}
            disabled={
              pending
            }
          >
            Accept transfer
          </Button>
          <Button
            size="large"
            variant="secondary"
            onClick={declineTransfer}
            isLoading={status?.decline === "pending"}
            disabled={
              pending
            }
          >
            Decline transfer
          </Button>
        </div>
      )}
      {errorMessage && <Text role="alert" className="text-danger">{errorMessage}</Text>}
    </div>
  )
}

export default TransferActions
