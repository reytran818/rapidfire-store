import { defineWidgetConfig } from "@medusajs/admin-sdk"
import { useEffect } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { useStaffMe } from "../lib/staff-api"
import { landingFor, staffLookupForbidden } from "../lib/staff-landing"

// Lives in the top bar, which Medusa renders on every main page and keeps when a page fails. Medusa opens everyone on
// /orders; an account with no role, or a role that cannot read orders, is moved to the first page it can read (or to
// the calm "your account is set up" page) instead of the server's 403 inside the error page. Renders nothing.
// The server gate still decides every request; this only reads GET /admin/staff/me. Every role may read it except the
// `integration` allow-list role, which gets a 403; on / and /orders only, that confirmed 403 also leads to the calm page.
const StaffLandingGuard = () => {
  const location = useLocation()
  const navigate = useNavigate()
  const { data, error } = useStaffMe()
  const forbidden = staffLookupForbidden(error)
  useEffect(() => {
    const decision = landingFor(data, location.pathname, forbidden)
    if (decision.kind === "redirect") {
      navigate(decision.to, { replace: true })
    }
  }, [data, forbidden, location.pathname, navigate])
  return null
}

export const config = defineWidgetConfig({ zone: "topbar" })
export default StaffLandingGuard
