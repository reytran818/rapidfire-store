import { Heading, Text } from "@modules/common/components/ui"
import LocalizedClientLink from "@modules/common/components/localized-client-link"

const SignInPrompt = () => {
  return (
    <div className="rf-cart-sign-in flex flex-wrap items-center justify-between gap-4">
      <div>
        <Heading level="h2" className="txt-medium-plus">
          Check out as a guest
        </Heading>
        <Text className="txt-medium text-ui-fg-subtle mt-1">
          Sign in to use a saved address.
        </Text>
      </div>
      <div>
        <LocalizedClientLink
          href="/account?returnTo=%2Fcart"
          className="inline-flex min-h-11 shrink-0 items-center justify-center whitespace-nowrap rounded-btn border border-hairline-strong bg-panel px-4 font-display text-sm font-bold text-fg hover:bg-panel-raised"
          data-testid="sign-in-button"
        >
          Sign in
        </LocalizedClientLink>
      </div>
    </div>
  )
}

export default SignInPrompt
