import { defineWidgetConfig } from "@medusajs/admin-sdk"
import { Button, Container, Heading, Text } from "@medusajs/ui"
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { staffRequest, type StaffMe } from "../lib/staff-api"
import { dashboardRefused } from "../lib/staff-landing"
import { SIGN_OUT_FAILED, leavePage, signOutStaff } from "../lib/staff-sign-out"

// Under the sign-in form. Medusa's dashboard reads the person's own GET /admin/users/me; when the gate refuses it with
// 403, Medusa silently returns to this page, which looks like a failed sign-in, so this explains it. The note shows only
// after that confirmed 403: never on success, while loading, on 401 (not signed in), on a server error or on a network
// failure. GET /admin/staff/me supplies the role name when it can be read. No permission changes.

/** HTTP status of the signed-in account's own record read; 0 when the server could not be reached. */
async function ownAccountStatus(): Promise<number> {
  try {
    const response = await fetch("/admin/users/me", { credentials: "include", headers: { Accept: "application/json" } })
    return response.status
  } catch {
    return 0
  }
}

const StaffLoginBlocked = () => {
  const [signingOut, setSigningOut] = useState(false)
  const [signOutFailed, setSignOutFailed] = useState(false)
  const own = useQuery({ queryKey: ["staff-login-own-account"], queryFn: ownAccountStatus, retry: false, staleTime: 0 })
  const { data } = useQuery({
    queryKey: ["staff-login-blocked"],
    queryFn: () => staffRequest<StaffMe>("/me"),
    retry: false,
    staleTime: 0,
    enabled: dashboardRefused(own.data),
  })
  if (!dashboardRefused(own.data)) return null
  const roleName = data?.role_label ?? data?.role ?? null
  return (
    <Container className="mt-4 flex flex-col gap-y-3 px-6 py-4" role="status" data-testid="staff-login-blocked">
      <Heading level="h2">You are signed in</Heading>
      <Text size="small" className="text-ui-fg-subtle">
        {roleName ? `Your role (${roleName}) cannot open the admin dashboard.` : "Your role cannot open the admin dashboard."} Ask an
        owner or manager to change your role.
      </Text>
      <div>
        <Button
          variant="secondary"
          size="small"
          isLoading={signingOut}
          onClick={async () => {
            setSigningOut(true)
            setSignOutFailed(false)
            if (await signOutStaff()) {
              leavePage()
              return
            }
            setSigningOut(false)
            setSignOutFailed(true)
          }}
        >
          {signOutFailed ? "Try signing out again" : "Sign out"}
        </Button>
      </div>
      {signOutFailed && (
        <Text size="small" className="text-ui-fg-error" role="alert" data-testid="staff-sign-out-error">
          {SIGN_OUT_FAILED}
        </Text>
      )}
    </Container>
  )
}

export const config = defineWidgetConfig({ zone: "login.after" })
export default StaffLoginBlocked
