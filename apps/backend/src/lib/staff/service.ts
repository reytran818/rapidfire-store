import type { MedusaContainer } from "@medusajs/framework/types"
import { STAFF_MODULE } from "../../modules/staff"
import type StaffModuleService from "../../modules/staff/service"

export type Scope = Pick<MedusaContainer, "resolve">

export function staffService(scope: Scope): StaffModuleService {
  return scope.resolve<StaffModuleService>(STAFF_MODULE)
}
