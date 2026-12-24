import { defineRouteConfig } from "@medusajs/admin-sdk"
import { UserGroup } from "@medusajs/icons"
import { SectionHub } from "../../components/nav/section-hub"

const TeamPage = () => <SectionHub section="team" />

export const config = defineRouteConfig({ label: "Team", icon: UserGroup, rank: 21 })
export default TeamPage
