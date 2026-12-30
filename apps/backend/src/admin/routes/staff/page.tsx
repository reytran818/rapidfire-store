import { offsetAfterEmptyPage } from "../../../lib/admin/paging"
import { defineRouteConfig } from "@medusajs/admin-sdk"
import { Alert, Badge, Button, Container, Heading, Input, Label, Select, Table, Text, toast, Toaster } from "@medusajs/ui"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { type InviteSent, type InvitesResponse, type RolesResponse, staffRequest, useStaffMe, when } from "../../lib/staff-api"

const NO_ROLE = "none"
const PAGE = 50
// Medusa UI draws a disabled option like an enabled one: grey it so a manager sees which roles only an owner can give.
// Medusa UI's own disabled trigger styling (disabled background and text) plus its disabled cursor, as its Input uses.
const DISABLED_TRIGGER = "disabled:cursor-not-allowed"
const option = (disabled: boolean) => ({ disabled, style: disabled ? { color: "var(--fg-disabled)", cursor: "not-allowed" } : undefined })

const StaffPage = () => {
  const queryClient = useQueryClient()
  const me = useStaffMe()
  // Owner (staff.manage): every role. Manager (staff.invite): invites and roles below manager only, never their own
  // account or an owner or manager (owner decision 2026-12-04). The server decides; this only hides what it would refuse.
  // Fail closed: until /admin/staff/me has answered, no role and no staff action is offered (review staff-approvals).
  const accessKnown = me.ready
  const canManage = me.can("staff.manage")
  const canInvite = me.can("staff.invite")
  const myId = me.data?.user_id ?? null
  const [offset, setOffset] = useState(0)
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["staff-roles", offset],
    queryFn: () => staffRequest<RolesResponse>(`/roles?${new URLSearchParams({ offset: String(offset), limit: String(PAGE) })}`),
    // A role without staff.invite gets a 403 here; the message below says so.
    retry: false,
  })

  // An action (approve, fulfil, delete ...) can empty the page staff are on: step back so the rows that remain show.
  useEffect(() => {
    if (data?.users.length !== undefined) {
      const back = offsetAfterEmptyPage(offset, data?.users.length, data?.count, PAGE)
      if (back !== null) setOffset(back)
    }
  }, [data?.users.length, data?.count, offset])
  const assign = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: string }) =>
      staffRequest<{ changed: boolean }>(`/roles/${userId}`, { method: "POST", body: JSON.stringify({ role: role === NO_ROLE ? null : role }) }),
    onSuccess: () => {
      toast.success("Role saved")
      void queryClient.invalidateQueries({ queryKey: ["staff-roles"] })
      void queryClient.invalidateQueries({ queryKey: ["staff-me"] })
    },
    onError: (e) => toast.error((e as Error).message),
  })

  if (isError) {
    return (
      <Container className="p-6">
        <Heading level="h1">Staff</Heading>
        <Alert variant="error" className="mt-3">
          {(error as Error).message}
        </Alert>
      </Container>
    )
  }
  if (isLoading || !data) {
    return (
      <Container className="p-6">
        <Heading level="h1">Staff</Heading>
        <Text className="mt-2 text-ui-fg-subtle">Loading...</Text>
      </Container>
    )
  }

  const assignable = new Set(canManage ? data.roles.map((r) => r.key) : canInvite ? data.manager_assignable_roles : [])
  const mayChange = (u: { id: string; role: string | null }) =>
    canManage || (canInvite && u.id !== myId && (u.role === null || data.manager_assignable_roles.includes(u.role)))
  const ownerOnly = data.owner_only_roles ?? {}
  const groups = [...new Set(data.permissions.map((p) => p.group))]
  const legacy = data.summary.legacy_full
  const none = data.summary.unassigned

  return (
    <div className="flex flex-col gap-y-3">
      <Toaster />
      <Container className="flex flex-col gap-y-3 px-6 py-4">
        <div>
          <Heading level="h1">Staff</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            Give each person a role. Their access is checked by the server on every action, not only by hiding buttons. Changes are written to Activity, and
            owner or manager grants email the staff alert list.
          </Text>
        </div>
        {legacy > 0 && (
          <Alert variant="warning">
            {legacy} existing account{legacy === 1 ? " keeps" : "s keep"} full access until you give {legacy === 1 ? "it" : "them"} a role. New accounts, for example
            someone who accepts an invite, start with no role and can only look until an owner sets one.
          </Alert>
        )}
        {none > 0 && (
          <Alert variant="info">
            {none} account{none === 1 ? " has" : "s have"} no role and can only look ({data.unassigned_access === "full" ? "the server is set to STAFF_UNASSIGNED_ACCESS=full, so they can do everything" : "no changes"}).
          </Alert>
        )}
        {me.checking && (
          <Text size="small" role="status" className="text-ui-fg-subtle" data-testid="staff-access-checking">
            Checking your access...
          </Text>
        )}
        {me.isError && (
          <Alert variant="error">
            <div className="flex flex-wrap items-center gap-3">
              <span>Could not check your access, so nothing can be changed here yet.</span>
              <Button size="small" variant="secondary" onClick={() => void me.refetch()}>
                Retry
              </Button>
            </div>
          </Alert>
        )}
        {accessKnown && !canManage && canInvite && (
          <Alert variant="info">
            You can invite staff and give the roles below manager. Only an owner can create or change an owner or manager, remove a role, delete staff
            or change your own role.
            {Object.values(ownerOnly).map((reason) => (
              <span key={reason} className="mt-1 block" data-testid="staff-owner-only-reason">
                {reason}
              </span>
            ))}
          </Alert>
        )}
        {accessKnown && !canManage && !canInvite && <Alert variant="info">Only an owner or manager can change roles. You can see the table below.</Alert>}
        <Table>
          <Table.Header>
            <Table.Row>
              <Table.HeaderCell>Account</Table.HeaderCell>
              <Table.HeaderCell>Role</Table.HeaderCell>
              <Table.HeaderCell>Last changed</Table.HeaderCell>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {data.users.map((u) => (
              <Table.Row key={u.id}>
                <Table.Cell>
                  <div className="flex flex-col">
                    <span>{u.name ?? u.email}</span>
                    {u.name && <span className="text-xs text-ui-fg-subtle">{u.email}</span>}
                  </div>
                </Table.Cell>
                <Table.Cell className="w-64">
                  <Select
                    size="small"
                    value={u.role ?? NO_ROLE}
                    disabled={!mayChange(u) || assign.isPending}
                    onValueChange={(role) => assign.mutate({ userId: u.id, role })}
                  >
                    <Select.Trigger aria-label={`Role for ${u.email}`} className={DISABLED_TRIGGER}>
                      <Select.Value />
                    </Select.Trigger>
                    <Select.Content>
                      <Select.Item value={NO_ROLE} {...option(!canManage)}>No role ({data.unassigned_access === "full" ? "full access" : "read only"})</Select.Item>
                      <Select.Item value="legacy_full" {...option(true)}>
                        Existing account (full access)
                      </Select.Item>
                      {data.roles.map((r) => (
                        <Select.Item key={r.key} value={r.key} {...option(!assignable.has(r.key))}>
                          {r.label}
                          {!canManage && canInvite && ownerOnly[r.key] ? " (owner only)" : ""}
                        </Select.Item>
                      ))}
                    </Select.Content>
                  </Select>
                </Table.Cell>
                <Table.Cell className="text-ui-fg-subtle">{u.assigned_at ? when(u.assigned_at) : "-"}</Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table>
        {data.count > PAGE ? (
          <Table.Pagination
            count={data.count}
            pageSize={PAGE}
            pageIndex={Math.floor(offset / PAGE)}
            pageCount={Math.max(1, Math.ceil(data.count / PAGE))}
            canPreviousPage={offset > 0}
            canNextPage={offset + PAGE < data.count}
            previousPage={() => setOffset(Math.max(0, offset - PAGE))}
            nextPage={() => setOffset(offset + PAGE)}
          />
        ) : null}
      </Container>

      {accessKnown ? (
        canInvite && <InviteStaff roles={data.roles.filter((r) => assignable.has(r.key))} />
      ) : (
        <InviteStaff roles={data.roles} locked />
      )}

      <Container className="flex flex-col gap-y-3 px-6 py-4">
        <div>
          <Heading level="h2">What each role can do</Heading>
          <Text size="small" className="text-ui-fg-subtle">
            Most roles can look at orders, products and customers; the agent roles (order desk, catalog and stock, and lifecycle and deals) see only
            the screens named in their description. A tick means the role holds that permission. The owner confirms this table (it is a proposal until then).
          </Text>
        </div>
        <div className="overflow-x-auto rounded outline-none focus-visible:shadow-borders-focus" tabIndex={0} role="region" aria-label="What each role can do (scrolls sideways on small screens)">
          <Table>
            <Table.Header>
              <Table.Row>
                <Table.HeaderCell>Change</Table.HeaderCell>
                {data.roles.map((r) => (
                  <Table.HeaderCell key={r.key} className="text-center" title={r.description}>
                    {r.label}
                  </Table.HeaderCell>
                ))}
              </Table.Row>
            </Table.Header>
            <Table.Body>
              {groups.map((group) => [
                <Table.Row key={`g-${group}`}>
                  <Table.Cell className="bg-ui-bg-subtle">
                    <Badge size="2xsmall" color="grey">
                      {group}
                    </Badge>
                  </Table.Cell>
                  {data.roles.map((r) => (
                    <Table.Cell key={r.key} className="bg-ui-bg-subtle" />
                  ))}
                </Table.Row>,
                ...data.permissions
                  .filter((p) => p.group === group)
                  .map((p) => (
                    <Table.Row key={p.key}>
                      <Table.Cell>{p.label}</Table.Cell>
                      {data.roles.map((r) => (
                        <Table.Cell key={r.key} className="text-center">
                          {r.permissions.includes(p.key) ? <span aria-label="allowed">Yes</span> : <span className="text-ui-fg-muted" aria-label="not allowed">-</span>}
                        </Table.Cell>
                      ))}
                    </Table.Row>
                  )),
              ])}
            </Table.Body>
          </Table>
        </div>
      </Container>
    </div>
  )
}

const INVITE_PAGE = 20

/** Send a staff invite with the role the person gets, and the pending invites this caller may resend or revoke. */
// `locked`: the caller's permissions are not known yet (loading or failed). Every control is disabled and nothing is fetched.
const InviteStaff = ({ roles, locked = false }: { roles: RolesResponse["roles"]; locked?: boolean }) => {
  const queryClient = useQueryClient()
  const [email, setEmail] = useState("")
  const [role, setRole] = useState<string>("")
  const [link, setLink] = useState<{ email: string; url: string; emailed: boolean } | null>(null)
  const invites = useQuery({ queryKey: ["staff-invites"], queryFn: () => staffRequest<InvitesResponse>("/invites"), retry: false, enabled: !locked })
  const label = (key: string | null) => roles.find((r) => r.key === key)?.label ?? (key ?? "No role")
  const show = (sent: InviteSent) => setLink({ email: sent.invite.email, emailed: sent.emailed, url: `${window.location.origin}/app/invite?token=${encodeURIComponent(sent.token)}` })
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["staff-invites"] })
  const send = useMutation({
    mutationFn: () => staffRequest<InviteSent>("/invites", { method: "POST", body: JSON.stringify({ email, role }) }),
    onSuccess: (sent) => {
      toast.success(sent.emailed ? "Invite emailed" : "Invite created")
      show(sent)
      setEmail("")
      refresh()
    },
    onError: (e) => toast.error((e as Error).message),
  })
  const resend = useMutation({
    mutationFn: (id: string) => staffRequest<InviteSent>(`/invites/${id}/resend`, { method: "POST" }),
    onSuccess: (sent) => {
      toast.success(sent.emailed ? "New invite emailed" : "New invite link created")
      show(sent)
      refresh()
    },
    onError: (e) => toast.error((e as Error).message),
  })
  const revoke = useMutation({
    mutationFn: (id: string) => staffRequest<{ deleted: boolean }>(`/invites/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      toast.success("Invite revoked")
      refresh()
    },
    onError: (e) => toast.error((e as Error).message),
  })
  const pending = (invites.data?.invites ?? []).slice(0, INVITE_PAGE)
  return (
    <Container className="flex flex-col gap-y-3 px-6 py-4">
      <div>
        <Heading level="h2">Invite staff</Heading>
        <Text size="small" className="text-ui-fg-subtle">
          The person gets the role you choose when they accept. They get an email with a link that works once and expires. Invites are written to Activity.
        </Text>
      </div>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          if (!locked && email && role) send.mutate()
        }}
      >
        <div className="flex min-w-64 flex-col gap-y-1">
          <Label htmlFor="staff-invite-email" size="small">
            Email
          </Label>
          <Input id="staff-invite-email" type="email" size="small" disabled={locked} className="placeholder-ui-fg-subtle" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" />
        </div>
        <div className="flex w-64 flex-col gap-y-1">
          <Label htmlFor="staff-invite-role" size="small">
            Role
          </Label>
          <Select size="small" value={role} onValueChange={setRole} disabled={locked}>
            <Select.Trigger id="staff-invite-role" aria-label="Role for the new staff member" className={DISABLED_TRIGGER}>
              {/* A coloured placeholder overrides the trigger's own disabled text colour: use Medusa's disabled token when locked. */}
              <Select.Value placeholder={<span className={locked ? "text-ui-fg-disabled" : "text-ui-fg-subtle"}>Choose a role</span>} />
            </Select.Trigger>
            <Select.Content>
              {roles.map((r) => (
                <Select.Item key={r.key} value={r.key} {...option(locked)}>
                  {r.label}
                </Select.Item>
              ))}
            </Select.Content>
          </Select>
        </div>
        <Button type="submit" size="small" variant="secondary" disabled={locked || !email || !role || send.isPending} isLoading={send.isPending}>
          Send invite
        </Button>
      </form>
      {link && (
        <Alert variant={link.emailed ? "success" : "warning"}>
          <div className="flex flex-col gap-y-1">
            <span>
              {link.emailed
                ? `Invite emailed to ${link.email}. If it does not arrive, send them this link; it is shown only now.`
                : `The email to ${link.email} could not be sent. Send them this link yourself; it is shown only now.`}
            </span>
            <code className="break-all text-xs" data-testid="staff-invite-link">{link.url}</code>
          </div>
        </Alert>
      )}
      {locked ? (
        <Text size="small" className="text-ui-fg-subtle">
          Invites show once your access is checked.
        </Text>
      ) : invites.isError ? (
        <Alert variant="error">{(invites.error as Error).message}</Alert>
      ) : pending.length > 0 ? (
        <Table>
          <Table.Header>
            <Table.Row>
              <Table.HeaderCell>Pending invite</Table.HeaderCell>
              <Table.HeaderCell>Role</Table.HeaderCell>
              <Table.HeaderCell>Expires</Table.HeaderCell>
              <Table.HeaderCell />
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {pending.map((invite) => (
              <Table.Row key={invite.id}>
                <Table.Cell>{invite.email}</Table.Cell>
                <Table.Cell>{label(invite.role)}</Table.Cell>
                <Table.Cell className="text-ui-fg-subtle">{invite.expires_at ? when(invite.expires_at) : "-"}</Table.Cell>
                <Table.Cell className="text-right">
                  {invite.can_change ? (
                    <div className="flex justify-end gap-x-2">
                      <Button size="small" variant="secondary" disabled={resend.isPending} onClick={() => resend.mutate(invite.id)}>
                        New link
                      </Button>
                      <Button size="small" variant="secondary" disabled={revoke.isPending} onClick={() => revoke.mutate(invite.id)}>
                        Revoke
                      </Button>
                    </div>
                  ) : (
                    <Text size="small" className="text-ui-fg-subtle">
                      Owner only
                    </Text>
                  )}
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table>
      ) : (
        <Text size="small" className="text-ui-fg-subtle">
          {invites.isLoading ? "Loading invites..." : "No pending invites."}
        </Text>
      )}
    </Container>
  )
}

// No label: this page is reached from the Insights/Team landing page, Today and the page finder (the URL is unchanged).
export const config = defineRouteConfig({})

export default StaffPage
