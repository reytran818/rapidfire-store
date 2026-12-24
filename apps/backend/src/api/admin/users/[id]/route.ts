import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { UpdateUserDTO } from "@medusajs/framework/types"
import { refetchUser } from "@medusajs/medusa/api/admin/users/helpers"
import { removeStaffUser, updateStaffUser } from "../../../../lib/staff/owners"

// Keep core validation and field selection, with the complete mutation protected by the owner lock.
export async function POST(req: AuthenticatedMedusaRequest<Omit<UpdateUserDTO, "id">>, res: MedusaResponse) {
  // The caller is re-checked under the account lock, and reserved staff_ metadata keys are refused (owners.ts).
  await updateStaffUser(req.scope, req.params.id, req.validatedBody, { id: req.auth_context?.actor_id, type: req.auth_context?.actor_type })
  const user = await refetchUser(req.params.id, req.scope, req.queryConfig.fields)
  res.status(200).json({ user })
}

// Override core deletion so it cannot race a role change or another owner's deletion.
export async function DELETE(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  await removeStaffUser(req.scope, req.params.id, req.auth_context.actor_id)
  res.status(200).json({ id: req.params.id, object: "user", deleted: true })
}
