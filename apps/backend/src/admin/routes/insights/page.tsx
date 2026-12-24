import { defineRouteConfig } from "@medusajs/admin-sdk"
import { ChartBar } from "@medusajs/icons"
import { Container, Heading, Text } from "@medusajs/ui"
import { Link } from "react-router-dom"
import { useStaffMe } from "../../lib/staff-api"
import { SectionHub } from "../../components/nav/section-hub"

const InsightsPage = () => {
  const me = useStaffMe()
  const analytics =
    me.data?.permissions.includes("visitors.view") && ["owner", "manager"].includes(me.data.role ?? "")
  return (
    <div className="flex flex-col gap-4">
      <SectionHub section="insights" />
      {analytics && (
        <Container data-analytics-root className="p-6">
          <Heading level="h2">Visitor and order analytics</Heading>
          <Text className="text-ui-fg-subtle my-2">
            Compare periods, follow checkout progress, explore events and view private, offline heatmaps.
          </Text>
          <Link className="text-ui-fg-base underline" to="/visitors">
            Open analytics dashboard
          </Link>
        </Container>
      )}
    </div>
  )
}

export const config = defineRouteConfig({ label: "Insights", icon: ChartBar, rank: 20 })
export default InsightsPage
