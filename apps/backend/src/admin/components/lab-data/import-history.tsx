import { ArrowUturnLeft } from "@medusajs/icons"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Badge, Button, Container, Heading, Table, Text, toast, usePrompt } from "@medusajs/ui"
import { listImports, rollbackImport } from "../../lib/lab-api"
import { formatDateTime } from "../../lib/lab-format"
import type { ImportRecord } from "../../lib/lab-types"

const STATUS: Record<ImportRecord["status"], { label: string; color: "green" | "grey" | "orange" | "red" }> = {
  applied: { label: "Applied", color: "green" },
  rolled_back: { label: "Rolled back", color: "grey" },
  applying: { label: "In progress", color: "orange" },
  failed: { label: "Failed", color: "red" },
  previewed: { label: "Preview only", color: "grey" },
}

export const ImportHistory = () => {
  const queryClient = useQueryClient()
  const dialog = usePrompt()
  const { data, isLoading, isError } = useQuery({
    queryKey: ["lab-data", "imports"],
    queryFn: listImports,
  })

  const rollback = useMutation({
    mutationFn: (id: string) => rollbackImport(id),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ["lab-data"] })
      const done = result.restored + result.profiles_removed
      toast.success("Import rolled back", {
        description:
          `${done} product${done === 1 ? "" : "s"} put back as before.` +
          (result.conflicts.length
            ? ` ${result.conflicts.length} had newer edits; those values were kept.`
            : ""),
      })
    },
    onError: (error) => toast.error(error instanceof Error ? error.message : "Roll back failed"),
  })

  const confirm = async (record: ImportRecord) => {
    const ok = await dialog({
      title: "Roll back this import?",
      description: `Values changed by "${record.file_name}" go back to what they were before. Anything edited by hand since is left alone.`,
      confirmText: "Roll back",
      cancelText: "Cancel",
      variant: "danger",
    })
    if (ok) {
      rollback.mutate(record.id)
    }
  }

  return (
    <Container className="divide-y p-0">
      <div className="px-6 py-4">
        <Heading level="h2">Import history</Heading>
        <Text size="small" className="text-ui-fg-subtle">
          Every bulk upload that was applied. Roll back puts the replaced values back, so a bad file is easy to undo.
        </Text>
      </div>
      {isLoading ? (
        <Text className="text-ui-fg-subtle px-6 py-6">Loading...</Text>
      ) : isError ? (
        <Text className="text-ui-fg-error px-6 py-6">Could not load the import history.</Text>
      ) : !data?.imports.length ? (
        <Text className="text-ui-fg-subtle px-6 py-6">No bulk uploads yet.</Text>
      ) : (
        <Table>
          <Table.Header>
            <Table.Row>
              <Table.HeaderCell>When</Table.HeaderCell>
              <Table.HeaderCell>File</Table.HeaderCell>
              <Table.HeaderCell>By</Table.HeaderCell>
              <Table.HeaderCell>Products updated</Table.HeaderCell>
              <Table.HeaderCell>Status</Table.HeaderCell>
              <Table.HeaderCell className="text-right">Action</Table.HeaderCell>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {data.imports.map((record) => {
              const status = STATUS[record.status]
              return (
                <Table.Row key={record.id}>
                  <Table.Cell>{formatDateTime(record.applied_at ?? record.created_at)}</Table.Cell>
                  <Table.Cell>{record.file_name}</Table.Cell>
                  <Table.Cell>{record.applied_by_email ?? "-"}</Table.Cell>
                  <Table.Cell>
                    {record.counts.applied ?? 0} of {record.counts.total ?? 0} rows
                  </Table.Cell>
                  <Table.Cell>
                    <Badge size="2xsmall" color={status.color}>
                      {status.label}
                    </Badge>
                    {record.status === "rolled_back" && (
                      <Text size="xsmall" className="text-ui-fg-muted">
                        {formatDateTime(record.rolled_back_at)}
                        {record.rolled_back_by_email ? ` by ${record.rolled_back_by_email}` : ""}
                      </Text>
                    )}
                  </Table.Cell>
                  <Table.Cell className="text-right">
                    {record.status === "applied" && (
                      <Button
                        variant="secondary"
                        size="small"
                        isLoading={rollback.isPending && rollback.variables === record.id}
                        onClick={() => confirm(record)}
                      >
                        <ArrowUturnLeft /> Roll back
                      </Button>
                    )}
                  </Table.Cell>
                </Table.Row>
              )
            })}
          </Table.Body>
        </Table>
      )}
    </Container>
  )
}
