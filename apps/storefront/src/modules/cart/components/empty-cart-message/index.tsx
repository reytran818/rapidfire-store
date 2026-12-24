import { Heading, Text } from "@modules/common/components/ui"

import ActionButton from "@modules/design/components/action-button"
import Sticker from "@modules/common/icons/sticker"

const EmptyCartMessage = () => {
  return (
    <div className="rf-cart-empty mx-auto flex min-h-96 max-w-lg flex-col items-start justify-center gap-4 py-8" data-rf-accent="empty" data-testid="empty-cart-message">
      <Sticker shape="receipt" size={20} />
      <Heading
        level="h1"
        className="rf-cart-title border-t border-hairline-strong pt-3"
      >
        Your cart is empty
      </Heading>
      <Text className="text-prose text-fg-muted">
        Items you add from the menu will show up here.
      </Text>
      <ActionButton href="/store" fullWidth size="lg">Shop now</ActionButton>
    </div>
  )
}

export default EmptyCartMessage
