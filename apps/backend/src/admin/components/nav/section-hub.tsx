import { Container, Heading, Skeleton, Text } from "@medusajs/ui"
import { useStaffMe } from "../../lib/staff-api"
import { groupedPages, type SectionId } from "../../lib/nav-model"
import { PageCards } from "./page-cards"

/** Landing page for a section that has no Medusa parent (Insights, Team): large cards to the pages the role may open. */
export const SectionHub = ({ section }: { section: SectionId }) => {
  const me = useStaffMe()
  const group = groupedPages(me.data?.permissions ?? null).find((g) => g.id === section)
  if (me.isLoading) {
    return (
      <Container className="flex flex-col gap-y-4 p-6" aria-busy="true">
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-[4.5rem] w-full" />
      </Container>
    )
  }
  if (!group) {
    return (
      <Container className="p-6">
        <Heading level="h1">Nothing here for your role</Heading>
        <Text className="text-ui-fg-subtle mt-1">Ask an owner if you need access to these pages.</Text>
      </Container>
    )
  }
  return (
    <Container className="flex flex-col gap-y-4 p-6">
      <PageCards group={group} headingLevel="h1" />
    </Container>
  )
}
