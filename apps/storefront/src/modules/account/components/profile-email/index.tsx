import { HttpTypes } from "@medusajs/types"

/** Read only: for a customer with a password the email is also the sign-in name, and the store has no way to change that. */
const ProfileEmail = ({ customer }: { customer: HttpTypes.StoreCustomer }) => (
  <div className="original-account-info rf-profile-editor text-note" data-testid="account-email">
    <div className="rf-profile-value">
      <h2 className="text-body font-semibold">Email</h2>
      <div className="min-w-0">
        <span className="font-semibold" data-testid="current-info">{customer.email}</span>
        <p className="mt-1 text-fg-muted">This is the email on your account. It cannot be changed here.</p>
      </div>
    </div>
  </div>
)

export default ProfileEmail
