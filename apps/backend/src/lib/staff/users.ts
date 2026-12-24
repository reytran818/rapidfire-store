import { Modules } from "@medusajs/framework/utils"
import type { Scope } from "./service"

export type StaffUserView = { id: string; email: string; first_name: string | null; last_name: string | null }

type UserService = {
  listUsers: (filters: Record<string, unknown>, config?: Record<string, unknown>) => Promise<StaffUserView[]>
}

/** Admin users by id (staff email addresses are shown on staff-only screens). */
export async function usersById(scope: Scope, ids: string[]): Promise<Map<string, StaffUserView>> {
  const unique = [...new Set(ids.filter(Boolean))]
  const out = new Map<string, StaffUserView>()
  if (!unique.length) {
    return out
  }
  const users = (await (scope.resolve(Modules.USER) as UserService).listUsers(
    { id: unique },
    { select: ["id", "email", "first_name", "last_name"], take: unique.length }
  )) as StaffUserView[]
  for (const u of users) {
    out.set(u.id, u)
  }
  return out
}

export function displayName(user: StaffUserView | undefined, fallback: string): string {
  if (!user) {
    return fallback
  }
  const name = [user.first_name, user.last_name].filter(Boolean).join(" ").trim()
  return name ? `${name} (${user.email})` : user.email
}
