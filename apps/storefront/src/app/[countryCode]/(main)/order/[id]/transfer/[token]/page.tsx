import { Heading, Text } from "@modules/common/components/ui"
import TransferActions from "@modules/order/components/transfer-actions"
import Panel from "@modules/design/components/panel"

export default async function TransferPage({
  params,
}: {
  params: { id: string; token: string }
}) {
  const { id, token } = params

  return (
    <div className="content-container py-8 desktop:py-12">
      <Panel className="mx-auto grid max-w-prose gap-4 border-t border-t-hairline-strong p-4 [overflow-wrap:anywhere] small:p-6" data-clarity-mask="True" data-rf-accent="section">
        <Heading level="h1" className="font-display text-section-title font-bold text-fg">
          Transfer request
        </Heading>
        <Text className="text-fg-muted">
          You&#39;ve received a request to transfer ownership of your order ({id}).
          If you agree to this request, you can approve the transfer by clicking
          the button below.
        </Text>
        <div className="w-full h-px bg-hairline" />
        <Text className="text-fg-muted">
          If you accept, the new owner will take over all responsibilities and
          permissions associated with this order.
        </Text>
        <Text className="text-fg-muted">
          If you do not recognize this request or wish to retain ownership, no
          further action is required.
        </Text>
        <div className="w-full h-px bg-hairline" />
        <TransferActions id={id} token={token} />
      </Panel>
    </div>
  )
}
