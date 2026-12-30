import { useQuery } from "@tanstack/react-query"

// Plain fetch against the admin's own origin (session cookie auth), like the other admin libs.

export class StaffApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = "StaffApiError"
    this.status = status
  }
}

export async function staffRequest<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(`/admin/staff${path}`, {
      credentials: "include",
      ...init,
      headers: {
        Accept: "application/json",
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...init?.headers,
      },
    })
  } catch {
    throw new StaffApiError("Could not reach the server. Check your connection and try again.", 0)
  }
  if (!response.ok) {
    let message = `Something went wrong (${response.status}).`
    try {
      const body = (await response.json()) as { message?: string }
      if (body.message) {
        message = body.message
      }
    } catch {
      // keep the generic message
    }
    throw new StaffApiError(message, response.status)
  }
  return (await response.json()) as T
}

export type StaffMe = {
  user_id: string | null
  role: string | null
  role_label: string | null
  unassigned_access: "full" | "read_only"
  permissions: string[]
}

/**
 * The answer of a /admin/staff/me query, or undefined when it may not be trusted. React Query keeps the last good data
 * when a refetch fails (status "error", data still set), so data alone is never proof of the caller's current access
 * (review staff-approvals-3 finding 1). Trusted only while the query is in a success state: a normal background refetch
 * after a good answer keeps working (status stays "success"), while a failed refetch, and any retry in flight after it,
 * is closed until a fresh answer arrives.
 */
export function trustedStaffMe(query: { status: string; isError: boolean; data: StaffMe | undefined }): StaffMe | undefined {
  return query.status === "success" && !query.isError ? query.data : undefined
}

/** The signed-in user's role and permissions. The server enforces; this only hides buttons that would be refused. */
export function useStaffMe() {
  const query = useQuery({ queryKey: ["staff-me"], queryFn: () => staffRequest<StaffMe>("/me"), staleTime: 30_000 })
  const trusted = trustedStaffMe(query)
  return {
    ...query,
    /**
     * Overrides React Query's `data`: undefined whenever the answer is not trusted (loading, failed, or a refetch that
     * failed after an earlier success), so every caller that reads `data.permissions` or `data.role` directly fails closed too.
     */
    data: trusted,
    /** True only while the caller's current permissions are known. */
    ready: !!trusted,
    /** Still asking the server (no trusted answer and no error yet). */
    checking: !trusted && !query.isError,
    /**
     * Fails closed: false for every permission while /admin/staff/me is loading, after it failed, and after a refetch
     * failed (review staff-approvals findings 1 and staff-approvals-3 finding 1). The server still decides every action.
     */
    can: (permission: string) => !!trusted && trusted.permissions.includes(permission),
  }
}

export type RoleDef = { key: string; label: string; description: string; permissions: string[] }
export type PermissionDef = { key: string; label: string; group: string }
export type StaffUserRow = { id: string; email: string; name: string | null; role: string | null; assigned_by: string | null; assigned_at: string | null }
export type RolesResponse = {
  unassigned_access: "full" | "read_only"
  roles: RoleDef[]
  permissions: PermissionDef[]
  // Counts over every account, not only the page of users.
  summary: { legacy_full: number; unassigned: number }
  /** Roles a manager (staff.invite without staff.manage) may give or invite for. */
  manager_assignable_roles: string[]
  owner_only_roles?: Record<string, string>
  count: number
  limit: number
  offset: number
  users: StaffUserRow[]
}

export type StaffInvite = { id: string; email: string; role: string | null; accepted: boolean; expires_at: string | null; created_at: string | null; can_change: boolean }
export type InvitesResponse = { invites: StaffInvite[] }
/** `emailed`: the mail service took the invite email; otherwise the inviter passes the link on. */
export type InviteSent = { invite: StaffInvite; token: string; emailed: boolean }

export type AuditEntry = {
  id: string
  created_at: string
  actor_id: string | null
  actor: string
  actor_role: string | null
  action: string
  outcome: "ok" | "failed" | "denied" | "aborted"
  status_code: number | null
  method: string | null
  path: string | null
  target_type: string | null
  target_id: string | null
  summary: string | null
  changes: Record<string, unknown> | null
  amount: number | null
  ip_digest: string | null
}
export type AuditResponse = { count: number; limit: number; offset: number; entries: AuditEntry[] }

export type StaffNote = { status?: "open" | "closed" | null; id: string; body: string; kind: string; created_at: string; author: string }
export type StaffFlag = {
  id: string
  target_type: string
  target_id: string
  flag: string
  label: string
  reason: string | null
  set_at: string
  resolved_at: string | null
  display_id?: number | null
  order_status?: string | null
}

export type BulkResult = { order_id: string; display_id: number | null; status: "done" | "skipped" | "failed"; message: string }

export function when(value: string | null | undefined): string {
  return value ? new Date(value).toLocaleString() : "-"
}
