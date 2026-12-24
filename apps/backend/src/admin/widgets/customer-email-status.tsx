import { defineWidgetConfig } from "@medusajs/admin-sdk"
import type { AdminCustomer, DetailWidgetProps } from "@medusajs/framework/types"
import { Alert, Badge, Container, Heading, Text } from "@medusajs/ui"
import { useQuery } from "@tanstack/react-query"
import { staffRequest } from "../lib/staff-api"

const CustomerEmailStatus = ({ data: customer }: DetailWidgetProps<AdminCustomer>) => {
  const query = useQuery({
    queryKey: ["customer-email-status", customer.id],
    queryFn: () => staffRequest<{ email_status: { marketing: string; suppressed: boolean } }>(`/customers/${customer.id}/email-status`),
  })
  const status = query.data?.email_status
  return (
    <Container className="flex flex-col gap-y-2 px-6 py-4">
      <Heading level="h2">Email consent</Heading>
      {query.isPending && <Text size="small">Loading email status...</Text>}
      {query.error && <Alert variant="error">{query.error.message}</Alert>}
      {status && <>
        <Text size="small">Marketing consent: <Badge color={status.marketing === "confirmed" ? "green" : "grey"}>{status.marketing}</Badge></Text>
        <Text size="small">Suppression: {status.suppressed ? "All non-transactional email blocked" : "Not suppressed"}</Text>
        <Text size="small" className="text-ui-fg-subtle">Read only. Confirmed consent is required for campaigns and reorder reminders.</Text>
      </>}
    </Container>
  )
}

export const config = defineWidgetConfig({ zone: "customer.details.side.after" })
export default CustomerEmailStatus
