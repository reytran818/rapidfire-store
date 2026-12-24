import { declineTransferRequest } from "@lib/data/orders"
import { Heading, Text } from "@modules/common/components/ui"
import Panel from "@modules/design/components/panel"

export default async function TransferPage({
  params,
}: {
  params: { id: string; token: string }
}) {
  const { id, token } = params

  const { success, error } = await declineTransferRequest(id, token)

  return (
    <div className="content-container py-8 desktop:py-12">
      <Panel className="mx-auto grid max-w-prose gap-4 border-t border-t-hairline-strong p-4 [overflow-wrap:anywhere] small:p-6" data-clarity-mask="True" data-rf-accent="section">
        <Heading level="h1" className="font-display text-section-title font-bold text-fg">
          Transfer request
        </Heading>
        {success && (
          <>
            <p className="font-display text-prose font-bold text-fg">
              Order transfer declined!
            </p>
            <Text className="text-fg-muted">
              Transfer of order {id} has been successfully declined.
            </Text>
          </>
        )}
        {!success && (
          <>
            <Text className="text-fg-muted">
              There was an error declining the transfer. Please try again.
            </Text>
            {error && (
              <Text className="text-danger">Error message: {error}</Text>
            )}
          </>
        )}
      </Panel>
    </div>
  )
}
