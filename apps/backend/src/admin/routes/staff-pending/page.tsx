import { defineRouteConfig } from "@medusajs/admin-sdk"
import { Button, Container, Heading, Text } from "@medusajs/ui"
import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { Link } from "react-router-dom"
import { useStaffMe } from "../../lib/staff-api"
import { landingFor, pendingReason, staffLookupForbidden } from "../../lib/staff-landing"
import { SIGN_OUT_FAILED, leavePage, signOutStaff } from "../../lib/staff-sign-out"

// The calm page an account lands on when it has nothing to read yet: a freshly accepted invite with no role, or a role
// with no admin page. It reads GET /admin/staff/me and GET /admin/users/me (the person's own record). The integration
// role gets a 403 on the first one (its route list lacks it); that confirmed refusal shows the neutral "no admin pages"
// text without a role name. No label in the config: routable, never in the sidebar.

type MeResponse = { user?: { email?: string | null } }

const loginPath = () => `${window.location.pathname.replace(/\/staff-pending\/?$/, "")}/login`

const StaffPendingPage = () => {
  const staff = useStaffMe()
  const user = useQuery({
    queryKey: ["staff-pending-user"],
    queryFn: async () => {
      const response = await fetch("/admin/users/me", { credentials: "include", headers: { Accept: "application/json" } })
      if (!response.ok) return null
      return ((await response.json()) as MeResponse).user?.email ?? null
    },
    staleTime: 60_000,
  })
  const [signingOut, setSigningOut] = useState(false)
  const [signOutFailed, setSignOutFailed] = useState(false)
  const forbidden = staffLookupForbidden(staff.error)
  const reason = pendingReason(staff.data, forbidden)
  const destination = staff.data && !reason ? landingFor(staff.data, "/orders") : null
  const homePath = destination?.kind === "redirect" ? destination.to : "/orders"

  return (
    <div className="flex min-h-[calc(100vh-57px-24px)] items-center justify-center p-4">
      <Container className="flex w-full max-w-lg flex-col gap-y-4 px-6 py-6" aria-live="polite" data-testid="staff-pending">
        <Heading level="h1">Your account is set up</Heading>
        {reason === "no_pages" ? (
          <Text className="text-ui-fg-subtle">
            Your role{staff.data?.role ? ` (${staff.data.role})` : ""} has no admin pages to open. Ask an owner or manager if you need a different role.
          </Text>
        ) : destination ? (
          <Text className="text-ui-fg-subtle">You have a role now and can open the admin.</Text>
        ) : (
          <Text className="text-ui-fg-subtle">
            An owner or manager needs to give you a role before you can see the store's data.
          </Text>
        )}
        <div className="flex flex-col gap-y-1">
          <Text size="small" weight="plus">Signed in as</Text>
          <Text size="small" className="text-ui-fg-subtle break-all" data-testid="staff-pending-email">
            {user.isLoading ? "Loading..." : user.data ?? "Your email could not be loaded."}
          </Text>
        </div>
        <div className="flex flex-wrap gap-2">
          {destination && (
            <Button asChild variant="primary" size="small">
              <Link to={homePath}>Open the admin</Link>
            </Button>
          )}
          <Button
            variant="secondary"
            size="small"
            isLoading={signingOut}
            onClick={async () => {
              setSigningOut(true)
              setSignOutFailed(false)
              if (await signOutStaff()) {
                leavePage(loginPath())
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
    </div>
  )
}

export const config = defineRouteConfig({})
export default StaffPendingPage
