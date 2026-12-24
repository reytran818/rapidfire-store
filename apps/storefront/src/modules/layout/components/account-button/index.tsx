import LocalizedClientLink from "@modules/common/components/localized-client-link/shell"
import { UserIcon } from "@modules/design/components/icons"

/**
 * Account icon at the right of the header (the original layout). The header HTML is one shared copy for every
 * shopper, so the label cannot say whether someone is signed in; the account page answers that.
 */
export default function AccountButton() {
  return (
    <LocalizedClientLink
      href="/account"
      aria-label="Account"
      data-testid="nav-account-button"
      className="rf-header-btn flex min-h-11 min-w-11 items-center justify-center rounded-full"
    >
      <UserIcon size={26} />
    </LocalizedClientLink>
  )
}
