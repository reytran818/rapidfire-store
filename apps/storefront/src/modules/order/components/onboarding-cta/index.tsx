"use client"

import { useRequestGeneration } from "@lib/hooks/use-request-generation"

import { unstable_rethrow } from "next/navigation"
import { useEffect, useState } from "react"
import { resetOnboardingState } from "@lib/data/onboarding"
import { Button, Container, Text } from "@modules/common/components/ui"

const OnboardingCta = ({ orderId }: { orderId: string }) => {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requests = useRequestGeneration([orderId])
  useEffect(() => { setPending(false) }, [orderId])
  const complete = async () => {
    const current = requests.begin()
    setPending(true)
    setError(null)
    try {
      await resetOnboardingState(orderId)
      if (!current()) return
    } catch (error) {
      unstable_rethrow(error)
      if (!current()) return
      setError("We could not complete setup. Please try again.")
    } finally {
      if (current()) setPending(false)
    }
  }
  return (
    <Container className="max-w-4xl h-full w-full">
      <div className="flex flex-col gap-y-4 center p-4 md:items-center">
        <Text className="text-ui-fg-base text-xl">
          Your test order was successfully created! 🎉
        </Text>
        <Text className="text-ui-fg-subtle text-small-regular">
          You can now complete setting up your store in the admin.
        </Text>
        <Button
          className="w-fit"
          size="large"
          onClick={complete}
          disabled={pending}
        >
          Complete setup in admin
        </Button>
        <p role="alert" className="text-danger">{error}</p>
      </div>
    </Container>
  )
}

export default OnboardingCta
